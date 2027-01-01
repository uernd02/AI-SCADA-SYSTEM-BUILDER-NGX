// N-Node Redundancy Cluster Coordinator (Application Layer — Clean Hexagonal Architecture).
// STRICT LAYER RULE: Depends ONLY on ../domain/* and ../ports/contracts.mjs.
// ZERO Node I/O, ZERO network/fs/db imports, ZERO sibling module imports.

import {
  computeConfigHash,
  defaultRedundancyConfig,
  stripSecretsForExport,
  validateRedundancyConfig,
} from '../domain/schema.mjs';
import { allowedPeerOrigins } from '../domain/security.mjs';
import { computeHealthScore } from '../domain/health.mjs';
import { evaluateClusterElection } from '../domain/election.mjs';
import {
  resolveAllDeviceOwnership,
  resolveDeviceOwnership,
} from '../domain/sharding.mjs';
import { createNoopPorts } from '../ports/contracts.mjs';

/**
 * Create the N-Node Cluster Coordinator.
 *
 * @param {{
 *   config?: Record<string, any>,
 *   localNodeId?: string,
 *   identityError?: string | null,
 *   ports?: Record<string, any>,
 *   projectId?: string,
 *   healthCollector?: ((ctx: Record<string, any>) => Promise<Record<string, any>> | Record<string, any>) | null,
 *   mode?: 'builder' | 'standalone',
 *   coldStartGraceTicks?: number,
 *   initialSyncReady?: boolean | null,
 * }} [options]
 */
export function createClusterCoordinator({
  config: rawConfig = null,
  localNodeId: initialLocalNodeId = 'standalone-local',
  identityError: initialIdentityError = null,
  ports: rawPorts = {},
  projectId = '',
  healthCollector = null,
  mode = 'standalone',
  coldStartGraceTicks = 3,
  initialSyncReady = null,
} = {}) {
  const ports = createNoopPorts(rawPorts);
  const subscribers = new Set();

  let config = defaultRedundancyConfig();
  let configHash = computeConfigHash(config);
  let localNodeId = String(initialLocalNodeId || 'standalone-local').trim();
  let identityError = initialIdentityError ? String(initialIdentityError) : null;

  function applyNormalizedConfig(nextRaw) {
    const validated = validateRedundancyConfig(nextRaw);
    if (!validated.ok) {
      throw new Error(`Invalid redundancy config: ${validated.errors.join('; ')}`);
    }
    config = validated.config;
    configHash = computeConfigHash(config);
  }

  if (rawConfig) {
    applyNormalizedConfig(rawConfig);
  }

  function isClusterEnabled() {
    return Boolean(config.enabled && config.mode !== 'standalone');
  }

  function getPeerNodes() {
    if (!Array.isArray(config.nodes)) return [];
    return config.nodes.filter((n) => n && n.id !== localNodeId);
  }

  function isConfiguredNode(nodeId) {
    return Boolean(nodeId && Array.isArray(config.nodes) && config.nodes.some((n) => n && n.id === nodeId));
  }

  // Internal FIFO promise mutex serializing all state mutations (NEVER held across outbound HTTP I/O
  // to prevent distributed AB-BA deadlocks between concurrent peer ticks and incoming heartbeats!).
  let opChain = Promise.resolve();
  function runSerialized(fn) {
    const next = opChain.then(fn, fn);
    opChain = next.catch(() => {});
    return next;
  }

  // Runtime state
  let started = false;
  let tickTimer = null;
  let activeHeartbeatIntervalMs = Math.max(200, Number(config.heartbeatIntervalMs || 1000));
  let activeTickPromise = null;
  let rerunTickRequested = false;
  let stateGeneration = 0;
  let flushInFlightPromise = null;
  let coldStartTicks = 0;
  let syncReady = initialSyncReady !== null
    ? Boolean(initialSyncReady)
    : (!isClusterEnabled() || getPeerNodes().length === 0);
  let configMismatch = false;
  let stableHealthySinceMs = null;
  let lastSyncSentAtMs = null;
  let lastSyncReceivedAtMs = null;
  let lastCatchupAtMs = null;
  let lastBackfillAtMs = 0;
  let lastTickAtMs = null;
  let manualSwitchTargetId = null;
  let manualSwitchEpochHint = 0;
  let manualFailbackRequested = false;

  /** @type {Map<string, Record<string, any>>} */
  const peerObservations = new Map();

  let localHealth = {
    score: 100,
    status: 'healthy',
    reasons: [],
    signals: {},
  };

  let witnessStatus = {
    enabled: Boolean(config.witness && config.witness.mode !== 'none'),
    mode: config.witness?.mode || 'none',
    granted: false,
    holderNodeId: null,
    epoch: null,
    latencyMs: 0,
    lastCheckedAtMs: null,
    error: null,
  };

  let electionState = evaluateClusterElection({
    config,
    localNodeId,
    nowMs: ports.clock.nowMs(),
    currentState: {
      epoch: isClusterEnabled() ? 0 : 1,
      leaderNodeId: isClusterEnabled() ? null : localNodeId,
      syncReady,
      configMatched: true,
      configHash,
    },
    localHealth,
    peers: [],
    witnessVote: false,
  });

  let cachedDeviceIds = [];
  let ownershipState = resolveAllDeviceOwnership({
    config,
    electionState,
    localNodeId,
    deviceIds: cachedDeviceIds,
  });
  let lastOwnershipSignature = '';

  function computeOwnershipSignature(el, own) {
    return [
      el.state,
      el.leaderNodeId || '',
      el.epoch,
      el.fencingToken || '',
      own.ownedDeviceIds.join(','),
      own.pollableDeviceIds.join(','),
    ].join('|');
  }

  function emitSubscribers(payload) {
    if (subscribers.size === 0) return;
    for (const fn of subscribers) {
      try {
        fn(payload);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  async function audit(action, detail, { severity = 'info', actor = 'system', metadata = null } = {}) {
    try {
      await ports.audit.record({
        projectId,
        category: 'REDUNDANCY',
        severity,
        action,
        actor,
        nodeId: localNodeId,
        detail,
        metadata,
        tsMs: ports.clock.nowMs(),
      });
    } catch {
      // Audit errors must never crash coordinator
    }
  }

  function buildHeartbeatPayload(nowMs) {
    const stableHealthyDurationMs = stableHealthySinceMs !== null
      ? Math.max(0, nowMs - stableHealthySinceMs)
      : 0;
    return {
      clusterId: config.clusterId,
      projectId,
      nodeId: localNodeId,
      state: electionState.state,
      clusterHealthMode: electionState.clusterHealthMode,
      leaderNodeId: electionState.leaderNodeId,
      acknowledgedLeaderId: electionState.leaderNodeId,
      epoch: electionState.epoch,
      fencingToken: electionState.fencingToken,
      healthScore: localHealth.score,
      healthStatus: localHealth.status,
      syncReady,
      configHash,
      stableHealthySinceMs,
      stableHealthyDurationMs,
      timestampMs: nowMs,
    };
  }

  function recordPeerObservation(peerId, data, nowMs, linkInfo = null) {
    const prev = peerObservations.get(peerId) || { nodeId: peerId };
    const remoteTs = typeof data?.serverTimeMs === 'number' && Number.isFinite(data.serverTimeMs)
      ? data.serverTimeMs
      : (typeof data?.timestampMs === 'number' && Number.isFinite(data.timestampMs) ? data.timestampMs : null);
    const clockOffsetMs = remoteTs !== null ? (nowMs - remoteTs) : (prev.clockOffsetMs ?? 0);
    const peerConfigHash = data?.configHash ?? prev.configHash ?? null;
    const matched = peerConfigHash === null ? true : peerConfigHash === configHash;
    const nextLeaderId = data?.acknowledgedLeaderId !== undefined
      ? data.acknowledgedLeaderId
      : (data?.leaderNodeId !== undefined ? data.leaderNodeId : (prev.leaderNodeId ?? null));
    const nextStableDurationMs =
      typeof data?.stableHealthyDurationMs === 'number' && Number.isFinite(data.stableHealthyDurationMs)
        ? Math.max(0, data.stableHealthyDurationMs)
        : (prev.stableHealthyDurationMs ?? null);

    const updated = {
      ...prev,
      nodeId: peerId,
      reachable: true,
      lastProbeOk: true,
      consecutiveFailures: 0,
      processHealthy: data?.processHealthy !== false,
      lastSeenMs: nowMs,
      state: data?.state ?? prev.state ?? 'UNKNOWN',
      leaderNodeId: nextLeaderId,
      acknowledgedLeaderId: nextLeaderId,
      epoch: Number.isInteger(data?.epoch) && data.epoch >= 0 ? data.epoch : (prev.epoch ?? 0),
      fencingToken: data?.fencingToken !== undefined ? data.fencingToken : (prev.fencingToken ?? null),
      healthScore: typeof data?.healthScore === 'number' && Number.isFinite(data.healthScore)
        ? data.healthScore
        : (prev.healthScore ?? 100),
      healthStatus: data?.healthStatus ?? prev.healthStatus ?? 'healthy',
      syncReady: data?.syncReady !== undefined ? Boolean(data.syncReady) : (prev.syncReady ?? false),
      stableHealthySinceMs: data?.stableHealthySinceMs !== undefined
        ? data.stableHealthySinceMs
        : (prev.stableHealthySinceMs ?? null),
      stableHealthyDurationMs: nextStableDurationMs,
      configHash: peerConfigHash,
      configMatched: matched,
      remoteTimestampMs: remoteTs ?? prev.remoteTimestampMs ?? null,
      clockOffsetMs,
      ...(linkInfo ? {
        viaSync: Boolean(linkInfo.viaSync),
        viaPlant: Boolean(linkInfo.viaPlant),
        syncConfigured: Boolean(linkInfo.syncConfigured),
        latencyMs: linkInfo.latencyMs ?? 0,
      } : {}),
    };

    peerObservations.set(peerId, updated);
    return updated;
  }

  async function probeAllPeersIO(nowMs) {
    const peers = getPeerNodes();
    if (peers.length === 0) {
      return { results: [], syncLinkConfigured: false, syncLinkHealthy: true };
    }

    const payload = buildHeartbeatPayload(nowMs);
    const settledList = await Promise.allSettled(
      peers.map(async (peer) => {
        const res = await ports.peerTransport.sendHeartbeat(peer, payload);
        return { peer, res };
      })
    );

    let syncLinkConfigured = false;
    let syncLinkHealthy = true;
    const probeOutcomes = [];

    for (const settled of settledList) {
      if (settled.status !== 'fulfilled') continue;
      const { peer, res } = settled.value;
      const peerHasSync = Boolean(peer.syncUrl && peer.syncUrl !== peer.baseUrl);
      if (peerHasSync) syncLinkConfigured = true;
      if (res && res.ok && peerHasSync && !res.viaSync) {
        syncLinkHealthy = false;
      }
      probeOutcomes.push({ peer, res, peerHasSync });
    }

    return { results: probeOutcomes, syncLinkConfigured, syncLinkHealthy };
  }

  function commitProbeOutcomesLocked(probeOutcomes, nowMs) {
    const failoverTimeoutMs = config.failoverTimeoutMs ?? 4000;
    for (const { peer, res, peerHasSync } of probeOutcomes) {
      if (!isConfiguredNode(peer.id) || peer.id === localNodeId) continue;

      if (res && res.ok) {
        const responseData = res.response || res.data || res;
        recordPeerObservation(peer.id, {
          ...responseData,
          serverTimeMs: res.peerTimestampMs ?? responseData?.serverTimeMs ?? responseData?.timestampMs ?? null,
        }, nowMs, {
          viaSync: Boolean(res.viaSync),
          viaPlant: res.viaPlant !== undefined ? Boolean(res.viaPlant) : true,
          syncConfigured: peerHasSync,
          latencyMs: res.latencyMs ?? 0,
        });
      } else {
        // Only apply probe failure if no fresh incoming heartbeat arrived from this peer AFTER probe started
        const prev = peerObservations.get(peer.id) || { nodeId: peer.id };
        if (typeof prev.lastSeenMs === 'number' && prev.lastSeenMs > nowMs) {
          continue;
        }
        // Honor failoverTimeoutMs: a single missed probe increments consecutiveFailures and marks lastProbeOk=false,
        // but does NOT flip reachable=false until (nowMs - lastSeenMs) > failoverTimeoutMs (or never seen).
        const prevLastSeenMs = typeof prev.lastSeenMs === 'number' && Number.isFinite(prev.lastSeenMs)
          ? prev.lastSeenMs
          : null;
        const timedOut = prevLastSeenMs === null || (nowMs - prevLastSeenMs) > failoverTimeoutMs;
        const consecutiveFailures = (Number.isInteger(prev.consecutiveFailures) ? prev.consecutiveFailures : 0) + 1;

        peerObservations.set(peer.id, {
          ...prev,
          nodeId: peer.id,
          reachable: !timedOut,
          lastProbeOk: false,
          consecutiveFailures,
          viaSync: false,
          viaPlant: false,
          syncConfigured: peerHasSync,
          latencyMs: res?.latencyMs ?? 0,
          lastError: res?.error || 'unreachable',
        });
      }
    }
  }

  function findReachableActiveLeader(nowMs) {
    const peers = getPeerNodes();
    const failoverTimeoutMs = config.failoverTimeoutMs ?? 4000;
    let bestPeer = null;
    let bestEpoch = -1;

    for (const peer of peers) {
      const obs = peerObservations.get(peer.id);
      if (!obs || !obs.reachable) continue;
      if (obs.lastSeenMs !== undefined && (nowMs - obs.lastSeenMs) > failoverTimeoutMs) continue;
      const claimsLeader = obs.state === 'ACTIVE_LEADER' || (obs.leaderNodeId === peer.id && obs.epoch > 0);
      if (claimsLeader && (obs.epoch ?? 0) >= bestEpoch) {
        bestEpoch = obs.epoch ?? 0;
        bestPeer = { peer, obs };
      }
    }
    return bestPeer;
  }

  function findHighestEpochReadyPeer(nowMs) {
    const peers = getPeerNodes();
    const failoverTimeoutMs = config.failoverTimeoutMs ?? 4000;
    let bestPeer = null;
    let bestEpoch = 0;

    for (const peer of peers) {
      const obs = peerObservations.get(peer.id);
      if (!obs || !obs.reachable || obs.configMatched === false || obs.syncReady !== true) continue;
      if (obs.lastSeenMs !== undefined && (nowMs - obs.lastSeenMs) > failoverTimeoutMs) continue;
      if (obs.state !== 'STANDBY_READY' && obs.state !== 'ACTIVE_LEADER') continue;
      if ((obs.epoch ?? 0) > bestEpoch) {
        bestEpoch = obs.epoch ?? 0;
        bestPeer = { peer, obs };
      }
    }
    return bestPeer;
  }

  async function runCatchupGateIfNeeded(nowMs) {
    if (!isClusterEnabled()) {
      syncReady = true;
      configMismatch = false;
      return;
    }
    if (syncReady) return;

    // Prefer reachable ACTIVE_LEADER, otherwise allow catch-up from highest-epoch reachable STANDBY_READY peer (H-04)
    const leaderMatch = findReachableActiveLeader(nowMs);
    const catchupMatch = leaderMatch || findHighestEpochReadyPeer(nowMs);
    const isActiveLeaderSource = Boolean(leaderMatch);

    if (catchupMatch) {
      const { peer, obs } = catchupMatch;
      if (obs.configMatched === false) {
        configMismatch = true;
        await audit('CONFIG_HASH_MISMATCH', `Config hash mismatch with peer "${peer.id}"; remaining in SYNCING.`, {
          severity: 'warning',
          metadata: { peerId: peer.id, peerConfigHash: obs.configHash, localConfigHash: configHash },
        });
        return;
      }

      const snapRes = await ports.peerTransport.fetchSnapshot(peer, {
        projectId,
        nodeId: localNodeId,
        configHash,
      });

      if (snapRes && snapRes.ok && snapRes.snapshot) {
        if (snapRes.configHash && snapRes.configHash !== configHash) {
          configMismatch = true;
          await audit('CONFIG_HASH_MISMATCH', `Snapshot config hash mismatch from "${peer.id}".`, {
            severity: 'warning',
            metadata: { peerId: peer.id },
          });
          return;
        }
        const applyRes = await ports.stateReplication.applySnapshot(snapRes.snapshot, { projectId });
        if (applyRes && applyRes.ok !== false) {
          configMismatch = false;
          syncReady = true;
          lastCatchupAtMs = nowMs;
          lastSyncReceivedAtMs = nowMs;
          const caughtUpEpoch = Number.isInteger(snapRes.epoch) ? snapRes.epoch : (obs.epoch ?? electionState.epoch);
          const nextLeaderId = isActiveLeaderSource
            ? peer.id
            : (obs.acknowledgedLeaderId || obs.leaderNodeId || electionState.leaderNodeId);
          electionState = {
            ...electionState,
            epoch: Math.max(electionState.epoch, caughtUpEpoch),
            ...(nextLeaderId ? { leaderNodeId: nextLeaderId } : {}),
          };
          await audit(
            'CATCHUP_COMPLETE',
            `Caught up snapshot from ${isActiveLeaderSource ? 'leader' : 'ready peer'} "${peer.id}" before entering STANDBY_READY.`,
            {
              metadata: { sourceNodeId: peer.id, leaderNodeId: nextLeaderId, epoch: caughtUpEpoch },
            }
          );
        }
      }
      return;
    }

    // No peer is currently an active leader or ready peer with epoch > 0.
    // If all nodes are cold-booting at epoch 0, exit SYNCING after coldStartGraceTicks so
    // initial cluster election proceeds cleanly without deadlock.
    const anyPeerHasEpoch = [...peerObservations.values()].some(
      (obs) => obs.reachable && (obs.epoch ?? 0) > 0
    );
    if (!anyPeerHasEpoch) {
      coldStartTicks += 1;
      if (coldStartTicks >= Math.max(0, coldStartGraceTicks)) {
        syncReady = true;
        configMismatch = false;
      }
    }
  }

  async function pushLiveStateSync(nowMs) {
    const peers = getPeerNodes();
    const failoverTimeoutMs = config.failoverTimeoutMs ?? 4000;
    const reachablePeers = peers.filter((peer) => {
      const obs = peerObservations.get(peer.id);
      return Boolean(
        obs &&
        obs.reachable &&
        obs.configMatched !== false &&
        (obs.lastSeenMs === undefined || (nowMs - obs.lastSeenMs) <= failoverTimeoutMs)
      );
    });
    if (reachablePeers.length === 0) return;

    const snapshot = await ports.stateReplication.captureSnapshot({ projectId });
    const payload = {
      clusterId: config.clusterId,
      projectId,
      senderNodeId: localNodeId,
      senderState: electionState.state,
      epoch: electionState.epoch,
      fencingToken: electionState.fencingToken,
      configHash,
      timestampMs: nowMs,
      snapshot,
    };

    const results = await Promise.allSettled(
      reachablePeers.map((peer) => ports.peerTransport.pushReplicationBatch(peer, payload))
    );

    const anyOk = results.some((r) => r.status === 'fulfilled' && r.value?.ok);
    if (anyOk) {
      lastSyncSentAtMs = nowMs;
    }
  }

  async function releaseWitnessLeaseIfHeld(nowMs) {
    const witnessEnabled = Boolean(
      config.witness &&
      config.witness.mode &&
      config.witness.mode !== 'none' &&
      config.witness.mode !== 'gateway-tcp'
    );
    if (!witnessEnabled || typeof ports.witness.releaseLease !== 'function') {
      return { ok: true, released: false };
    }
    try {
      const res = await ports.witness.releaseLease({
        clusterId: config.clusterId,
        projectId,
        nodeId: localNodeId,
        epoch: electionState.epoch,
        nowMs,
      });
      if (res?.released) {
        witnessStatus = {
          ...witnessStatus,
          granted: false,
          holderNodeId: null,
          lastCheckedAtMs: nowMs,
        };
      }
      return res;
    } catch (err) {
      return { ok: false, released: false, error: err?.message || 'witness_release_failed' };
    }
  }

  async function reconcileOwnership(nowMs) {
    try {
      const ids = await ports.deviceOwnershipHook.getDeviceIds({ projectId });
      if (Array.isArray(ids)) {
        cachedDeviceIds = ids;
      }
    } catch {
      // Keep last known device IDs
    }

    ownershipState = resolveAllDeviceOwnership({
      config,
      electionState,
      localNodeId,
      deviceIds: cachedDeviceIds,
    });

    const nextSig = computeOwnershipSignature(electionState, ownershipState);
    if (nextSig !== lastOwnershipSignature) {
      lastOwnershipSignature = nextSig;
      await ports.deviceOwnershipHook.onOwnershipChanged({
        projectId,
        localNodeId,
        state: electionState.state,
        leaderNodeId: electionState.leaderNodeId,
        epoch: electionState.epoch,
        fencingToken: electionState.fencingToken,
        ownedDeviceIds: ownershipState.ownedDeviceIds,
        pollableDeviceIds: ownershipState.pollableDeviceIds,
        assignments: ownershipState.assignments,
        tsMs: nowMs,
      });
      return true;
    }
    return false;
  }

  async function evaluateFencedIdentity(nowMs) {
    electionState = {
      state: 'FENCED',
      clusterHealthMode: 'SPLIT_BRAIN_FENCED',
      localNodeId,
      leaderNodeId: null,
      isLeader: false,
      canWrite: false,
      epoch: electionState.epoch,
      fencingToken: null,
      quorum: { totalVoters: config.nodes.length, quorumRequired: Math.floor(config.nodes.length / 2) + 1, votes: 0, hasQuorum: false },
      quorumWarning: null,
      fencedReason: 'invalid_node_identity',
      maxClockDriftMs: 0,
      clockDriftWarning: false,
      eligibleNodeIds: [],
      reachablePeerIds: [],
      peerStatuses: [],
      reason: identityError || 'invalid_node_identity',
    };
    await reconcileOwnership(nowMs);
    return electionState;
  }

  /**
   * Execute one full deterministic cluster heartbeat, health, witness, election,
   * catch-up / replication, and Store-and-Forward flush cycle.
   * Outbound network I/O runs OUTSIDE `opChain` (preventing AB-BA deadlocks with peer heartbeats),
   * while all state commits run atomically INSIDE `runSerialized` (`opChain`)!
   */
  async function executeSingleTick() {
    const nowMs = ports.clock.nowMs();
    lastTickAtMs = nowMs;

    // Fail-closed if local node identity resolution failed while redundancy is enabled
    if (isClusterEnabled() && identityError) {
      return runSerialized(() => evaluateFencedIdentity(nowMs));
    }

    // 1. Standalone / Disabled fast path
    if (!isClusterEnabled()) {
      const signals = typeof healthCollector === 'function'
        ? await healthCollector({ projectId, dbTopology: config.dbTopology, syncLinkConfigured: false, syncLinkHealthy: true })
        : { processHealthy: true, dbHealthy: true };
      return runSerialized(async () => {
        if (isClusterEnabled()) return electionState;
        const scored = computeHealthScore(signals, { ...config.health, dbTopology: config.dbTopology });
        localHealth = { ...scored, signals };
        electionState = evaluateClusterElection({
          config,
          localNodeId,
          nowMs,
          currentState: electionState,
          localHealth,
          peers: [],
          witnessVote: false,
        });
        await reconcileOwnership(nowMs);
        return electionState;
      });
    }

    // 2. Phase 1a (NO lock held): Dual-path heartbeat probes across all N-1 peers
    const { results: probeOutcomes, syncLinkConfigured, syncLinkHealthy } = await probeAllPeersIO(nowMs);

    // 2b. Commit probe outcomes & check catch-up / M-01 hold-down reset atomically under lock
    const phase1Plan = await runSerialized(() => {
      if (!isClusterEnabled()) return { disabled: true };
      const commitNow = ports.clock.nowMs();
      commitProbeOutcomesLocked(probeOutcomes, nowMs);

      const prevState = electionState.state;
      const prevEpoch = electionState.epoch;

      // M-01: Reset stableHealthySinceMs BEFORE catch-up whenever recovering from FENCED or not yet syncReady!
      if (prevState === 'FENCED' || !syncReady) {
        stableHealthySinceMs = null;
      }
      if (prevState === 'FENCED') {
        const activeLeader = findReachableActiveLeader(commitNow);
        if (activeLeader && (activeLeader.obs.epoch ?? 0) >= prevEpoch) {
          syncReady = false;
        }
      }

      // Decide catch-up source if still !syncReady
      let catchupTarget = null;
      let catchupConfigMismatch = false;
      if (!syncReady) {
        const leaderMatch = findReachableActiveLeader(commitNow);
        const match = leaderMatch || findHighestEpochReadyPeer(commitNow);
        if (match) {
          if (match.obs.configMatched === false) {
            configMismatch = true;
            catchupConfigMismatch = true;
          } else {
            catchupTarget = {
              peer: match.peer,
              obs: { ...match.obs },
              isActiveLeaderSource: Boolean(leaderMatch),
            };
          }
        } else {
          const anyPeerHasEpoch = [...peerObservations.values()].some(
            (obs) => obs.reachable && (obs.epoch ?? 0) > 0
          );
          if (!anyPeerHasEpoch) {
            coldStartTicks += 1;
            if (coldStartTicks >= Math.max(0, coldStartGraceTicks)) {
              syncReady = true;
              configMismatch = false;
            }
          }
        }
      }

      return {
        disabled: false,
        prevState,
        prevEpoch,
        catchupTarget,
        catchupConfigMismatch,
        cfgSnapshot: config,
        cfgHashSnapshot: configHash,
      };
    });

    if (phase1Plan.disabled) return electionState;

    if (phase1Plan.catchupConfigMismatch) {
      await audit('CONFIG_HASH_MISMATCH', 'Config hash mismatch with catch-up peer; remaining in SYNCING.', {
        severity: 'warning',
      });
    }

    // 3. Phase 1b (NO lock held): Catch-up snapshot fetch if needed
    let fetchedCatchup = null;
    if (phase1Plan.catchupTarget) {
      const { peer, obs, isActiveLeaderSource } = phase1Plan.catchupTarget;
      const snapRes = await ports.peerTransport.fetchSnapshot(peer, {
        projectId,
        nodeId: localNodeId,
        configHash: phase1Plan.cfgHashSnapshot,
      });
      if (snapRes && snapRes.ok && snapRes.snapshot) {
        fetchedCatchup = { peer, obs, isActiveLeaderSource, snapRes };
      }
    }

    if (fetchedCatchup) {
      const { peer, obs, isActiveLeaderSource, snapRes } = fetchedCatchup;
      if (snapRes.configHash && snapRes.configHash !== phase1Plan.cfgHashSnapshot) {
        await runSerialized(() => {
          configMismatch = true;
        });
        await audit('CONFIG_HASH_MISMATCH', `Snapshot config hash mismatch from "${peer.id}".`, {
          severity: 'warning',
          metadata: { peerId: peer.id },
        });
      } else {
        const applyRes = await ports.stateReplication.applySnapshot(snapRes.snapshot, { projectId });
        if (applyRes && applyRes.ok !== false) {
          const caughtUpEpoch = Number.isInteger(snapRes.epoch) ? snapRes.epoch : (obs.epoch ?? electionState.epoch);
          const nextLeaderId = isActiveLeaderSource
            ? peer.id
            : (obs.acknowledgedLeaderId || obs.leaderNodeId || null);
          await runSerialized(() => {
            const cNow = ports.clock.nowMs();
            configMismatch = false;
            syncReady = true;
            lastCatchupAtMs = cNow;
            lastSyncReceivedAtMs = cNow;
            electionState = {
              ...electionState,
              epoch: Math.max(electionState.epoch, caughtUpEpoch),
              ...(nextLeaderId ? { leaderNodeId: nextLeaderId } : {}),
            };
          });
          await audit(
            'CATCHUP_COMPLETE',
            `Caught up snapshot from ${isActiveLeaderSource ? 'leader' : 'ready peer'} "${peer.id}" before entering STANDBY_READY.`,
            {
              metadata: { sourceNodeId: peer.id, leaderNodeId: nextLeaderId, epoch: caughtUpEpoch },
            }
          );
        }
      }
    }

    // 4. Phase 1c (NO lock held): Local health scoring
    const signals = typeof healthCollector === 'function'
      ? await healthCollector({
          projectId,
          dbTopology: config.dbTopology,
          syncLinkConfigured,
          syncLinkHealthy,
          plantLinkHealthy: true,
        })
      : {
          processHealthy: true,
          plantLinkHealthy: true,
          syncLinkConfigured,
          syncLinkHealthy,
          dbHealthy: true,
        };

    const scored = computeHealthScore(signals, {
      ...config.health,
      dbTopology: config.dbTopology,
    });

    // Determine witness action under lock before executing outbound witness I/O
    const witnessPlan = await runSerialized(() => {
      const wNow = ports.clock.nowMs();
      localHealth = { ...scored, signals };
      const minHealthy = config.health?.minHealthyScore ?? 60;
      if (localHealth.score >= minHealthy && syncReady && !configMismatch && phase1Plan.prevState !== 'FENCED') {
        if (stableHealthySinceMs === null) {
          stableHealthySinceMs = wNow;
        }
      } else {
        stableHealthySinceMs = null;
      }

      const witnessEnabled = Boolean(config.witness && config.witness.mode && config.witness.mode !== 'none');
      if (!witnessEnabled) {
        return { enabled: false, mode: 'none' };
      }

      const isSwitchoverOrFailback = Boolean(manualSwitchTargetId === localNodeId || manualFailbackRequested);
      const reachableLeader = findReachableActiveLeader(wNow);
      const passiveStandbyWitnessCheck =
        config.witness.mode !== 'gateway-tcp' &&
        !electionState.isLeader &&
        !isSwitchoverOrFailback &&
        Boolean(reachableLeader);

      return {
        enabled: true,
        mode: config.witness.mode,
        clusterId: config.clusterId,
        configHash,
        failoverTimeoutMs: config.failoverTimeoutMs ?? 4000,
        healthScore: localHealth.score,
        passiveStandbyWitnessCheck,
        reachableLeader: reachableLeader ? { peerId: reachableLeader.peer.id, epoch: reachableLeader.obs?.epoch ?? null } : null,
        witnessEpoch: manualSwitchTargetId === localNodeId
          ? Math.max(electionState.epoch, manualSwitchEpochHint)
          : electionState.epoch,
        generation: stateGeneration,
      };
    });

    // 5. Phase 1d (NO lock held): Outbound Witness RPC
    let witnessGranted = false;
    let nextWitnessStatus;
    const wNow = ports.clock.nowMs();
    if (witnessPlan.enabled) {
      if (witnessPlan.passiveStandbyWitnessCheck) {
        const stRes = await ports.witness.checkStatus({ clusterId: witnessPlan.clusterId });
        const witnessReachable = Boolean(stRes?.ok && stRes?.reachable !== false);
        const holderMatchesLeader = Boolean(
          stRes?.holderNodeId &&
          witnessPlan.reachableLeader?.peerId &&
          stRes.holderNodeId === witnessPlan.reachableLeader.peerId
        );
        // C-03: Count witness as partition voter when witness is reachable AND confirms the reachable leader
        // holds the lease (prevents 3-node + Witness false fencing on passive standby without stealing lease!).
        witnessGranted = witnessReachable && holderMatchesLeader;
        nextWitnessStatus = {
          enabled: true,
          mode: witnessPlan.mode,
          granted: witnessGranted,
          holderNodeId: stRes?.holderNodeId ?? witnessPlan.reachableLeader?.peerId ?? null,
          epoch: stRes?.epoch ?? witnessPlan.reachableLeader?.epoch ?? null,
          latencyMs: stRes?.latencyMs ?? 0,
          lastCheckedAtMs: wNow,
          error: stRes?.ok === false ? (stRes?.error || null) : null,
        };
      } else {
        const leaseTtlMs = Math.max(witnessPlan.failoverTimeoutMs * 2, 5000);
        const wRes = await ports.witness.acquireOrRenewLease({
          clusterId: witnessPlan.clusterId,
          projectId,
          nodeId: localNodeId,
          epoch: witnessPlan.witnessEpoch,
          healthScore: witnessPlan.healthScore,
          configHash: witnessPlan.configHash,
          ttlMs: leaseTtlMs,
          nowMs: wNow,
        });
        witnessGranted = Boolean(wRes?.granted && !wRes?.nonExclusive && witnessPlan.mode !== 'gateway-tcp');
        nextWitnessStatus = {
          enabled: true,
          mode: witnessPlan.mode,
          granted: witnessGranted,
          ...(witnessPlan.mode === 'gateway-tcp'
            ? { exclusive: false, gatewayReachable: Boolean(wRes?.gatewayReachable ?? wRes?.reachable) }
            : {}),
          holderNodeId: wRes?.holderNodeId ?? null,
          epoch: wRes?.epoch ?? null,
          latencyMs: wRes?.latencyMs ?? 0,
          lastCheckedAtMs: wNow,
          error: wRes?.ok ? null : (wRes?.error || null),
        };
      }
    } else {
      nextWitnessStatus = {
        enabled: false,
        mode: 'none',
        granted: false,
        holderNodeId: null,
        epoch: null,
        latencyMs: 0,
        lastCheckedAtMs: wNow,
        error: null,
      };
    }

    // 6. Phase 2 (HOLD lock): Deterministic N-Node election & atomic ownership commit
    const commitOutcome = await runSerialized(async () => {
      if (!isClusterEnabled()) {
        return { disabled: true, election: electionState };
      }

      const evalNow = ports.clock.nowMs();
      witnessStatus = nextWitnessStatus;

      const prevState = electionState.state;
      const prevLeader = electionState.leaderNodeId;
      const prevEpoch = electionState.epoch;

      const stableHealthyDurationMs = stableHealthySinceMs !== null
        ? Math.max(0, evalNow - stableHealthySinceMs)
        : 0;

      const nextElection = evaluateClusterElection({
        config,
        localNodeId,
        nowMs: evalNow,
        currentState: {
          ...electionState,
          syncReady,
          configMatched: !configMismatch,
          configHash,
          stableHealthySinceMs,
          stableHealthyDurationMs,
        },
        localHealth,
        peers: [...peerObservations.values()],
        witnessVote: witnessGranted,
        manualSwitchTargetId,
        manualFailbackRequested,
      });

      if (manualSwitchTargetId && (nextElection.leaderNodeId === manualSwitchTargetId || nextElection.reason === 'manual_switchover')) {
        manualSwitchTargetId = null;
        manualSwitchEpochHint = 0;
      }
      if (manualFailbackRequested) {
        manualFailbackRequested = false;
      }

      const steppedDownFromLeader = prevState === 'ACTIVE_LEADER' && nextElection.state !== 'ACTIVE_LEADER';
      const holdsWitnessWhileNotLeader =
        nextElection.state !== 'ACTIVE_LEADER' &&
        (steppedDownFromLeader || witnessStatus.holderNodeId === localNodeId);

      electionState = nextElection;
      const ownershipChanged = await reconcileOwnership(evalNow);

      const stateChanged =
        prevState !== electionState.state ||
        prevLeader !== electionState.leaderNodeId ||
        prevEpoch !== electionState.epoch;

      const shouldSyncOut =
        electionState.isLeader ||
        (config.mode === 'active-active' && ownershipState.ownedDeviceIds.length > 0);

      return {
        disabled: false,
        evalNow,
        prevState,
        prevLeader,
        prevEpoch,
        election: electionState,
        stateChanged,
        ownershipChanged,
        holdsWitnessWhileNotLeader,
        shouldSyncOut,
      };
    });

    if (commitOutcome.disabled) return commitOutcome.election;

    // 7. Phase 3 (NO lock held): Witness release if non-leader holds it, audit, live sync, backfill, SSE notify
    if (commitOutcome.holdsWitnessWhileNotLeader) {
      await releaseWitnessLeaseIfHeld(commitOutcome.evalNow);
    }

    if (commitOutcome.stateChanged) {
      const el = commitOutcome.election;
      const sev = el.state === 'FENCED' ? 'critical' : 'info';
      const action = el.state === 'FENCED'
        ? 'NODE_FENCED'
        : (el.isLeader && commitOutcome.prevState !== 'ACTIVE_LEADER'
            ? 'LEADER_ELECTED'
            : 'ROLE_TRANSITION');
      await audit(
        action,
        `Node "${localNodeId}" transitioned ${commitOutcome.prevState} -> ${el.state} (leader=${el.leaderNodeId || 'none'}, epoch=${el.epoch}, reason=${el.reason})`,
        {
          severity: sev,
          metadata: {
            fromState: commitOutcome.prevState,
            toState: el.state,
            previousLeader: commitOutcome.prevLeader,
            leaderNodeId: el.leaderNodeId,
            epoch: el.epoch,
            reason: el.reason,
          },
        }
      );
    }

    if (commitOutcome.shouldSyncOut) {
      await pushLiveStateSync(commitOutcome.evalNow);

      if (config.storeAndForward?.enabled !== false && localHealth.signals?.dbHealthy !== false) {
        const intervalMs = config.storeAndForward?.backfillIntervalMs ?? 1000;
        if ((commitOutcome.evalNow - lastBackfillAtMs) >= intervalMs) {
          lastBackfillAtMs = commitOutcome.evalNow;
          const st = await ports.spoolStorage.stats();
          if (st.totalItems > 0) {
            await flushSpool();
          }
        }
      }
    }

    if (commitOutcome.stateChanged || commitOutcome.ownershipChanged || subscribers.size > 0) {
      const statusSnapshot = await getStatus();
      emitSubscribers(statusSnapshot);
    }

    return commitOutcome.election;
  }

  /**
   * Public `tick()` — coalesces concurrent ticks without dropping explicit follow-up runs.
   */
  async function tick({ forceFresh = false } = {}) {
    if (activeTickPromise) {
      if (!forceFresh) {
        return activeTickPromise;
      }
      rerunTickRequested = true;
      await activeTickPromise.catch(() => {});
      return tick({ forceFresh: false });
    }

    activeTickPromise = (async () => {
      let latest = await executeSingleTick();
      while (rerunTickRequested) {
        rerunTickRequested = false;
        latest = await executeSingleTick();
      }
      return latest;
    })();

    try {
      return await activeTickPromise;
    } finally {
      activeTickPromise = null;
    }
  }

  function scheduleTimerTick() {
    if (activeTickPromise) return;
    tick({ forceFresh: false }).catch(() => {});
  }

  function armHeartbeatTimer() {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    activeHeartbeatIntervalMs = Math.max(200, Number(config.heartbeatIntervalMs || 1000));
    tickTimer = setInterval(scheduleTimerTick, activeHeartbeatIntervalMs);
    tickTimer.unref?.();
  }

  function start() {
    if (started) return;
    started = true;
    armHeartbeatTimer();
    scheduleTimerTick();
  }

  function stop() {
    started = false;
    rerunTickRequested = false;
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  // ── Incoming Authenticated Peer Handlers ────────────────────────────────────

  async function handleIncomingHeartbeat(payload = {}, { fromNodeId = null, nowMs: explicitNow } = {}) {
    const out = await runSerialized(async () => {
      const nowMs = Number.isFinite(explicitNow) ? explicitNow : ports.clock.nowMs();
      const authNodeId = typeof fromNodeId === 'string' ? fromNodeId.trim() : '';
      const payloadNodeId = typeof payload?.nodeId === 'string' ? payload.nodeId.trim() : '';

      // L-01: Enforce payload.nodeId === fromNodeId and verify membership in config.nodes
      if (authNodeId && payloadNodeId && payloadNodeId !== authNodeId) {
        return {
          response: {
            ok: false,
            code: 'NODE_ID_MISMATCH',
            error: `Heartbeat payload nodeId "${payloadNodeId}" does not match authenticated sender "${authNodeId}"`,
          },
        };
      }

      const peerId = authNodeId || payloadNodeId;
      if (!peerId) {
        return { response: { ok: false, code: 'MISSING_NODE_ID', error: 'Peer nodeId is required' } };
      }
      if (isClusterEnabled() && !isConfiguredNode(peerId)) {
        return { response: { ok: false, code: 'UNKNOWN_NODE', error: `Node "${peerId}" is not in cluster membership` } };
      }

      const obs = recordPeerObservation(peerId, payload, nowMs);
      const reportedLeaderId = obs.acknowledgedLeaderId || obs.leaderNodeId || null;
      let steppedDownInfo = null;

      // Step down immediately if a valid peer holds or recognizes a strictly higher-epoch leader (C-02)
      if (
        obs.configMatched &&
        Number.isInteger(obs.epoch) &&
        obs.epoch > electionState.epoch
      ) {
        const wasLeader = electionState.isLeader;
        const peerIsActiveLeader = obs.state === 'ACTIVE_LEADER';
        const peerReportsOtherLeader = Boolean(
          reportedLeaderId &&
          reportedLeaderId !== localNodeId &&
          isConfiguredNode(reportedLeaderId)
        );
        const adoptedLeaderId = peerIsActiveLeader
          ? peerId
          : (peerReportsOtherLeader ? reportedLeaderId : null);
        const shouldAdoptLeader = Boolean(adoptedLeaderId) && (wasLeader || !electionState.leaderNodeId || electionState.leaderNodeId !== adoptedLeaderId);

        electionState = {
          ...electionState,
          epoch: obs.epoch,
          ...(shouldAdoptLeader
            ? {
                state: syncReady ? 'STANDBY_READY' : 'SYNCING',
                leaderNodeId: adoptedLeaderId,
                isLeader: false,
                canWrite: false,
                fencingToken: config.mode === 'active-active'
                  ? `${obs.epoch}:${adoptedLeaderId}:s${electionState.shardEpoch || 1}`
                  : `${obs.epoch}:${adoptedLeaderId}`,
                reason: wasLeader ? 'stepped_down_higher_epoch_peer' : 'adopted_active_leader_peer',
              }
            : {}),
        };
        stateGeneration += 1;
        if (wasLeader && shouldAdoptLeader) {
          await reconcileOwnership(nowMs);
          steppedDownInfo = { peerId, adoptedLeaderId, epoch: obs.epoch, nowMs };
        }
      }

      const stableHealthyDurationMs = stableHealthySinceMs !== null
        ? Math.max(0, nowMs - stableHealthySinceMs)
        : 0;

      return {
        steppedDownInfo,
        response: {
          ok: true,
          clusterId: config.clusterId,
          nodeId: localNodeId,
          state: electionState.state,
          clusterHealthMode: electionState.clusterHealthMode,
          leaderNodeId: electionState.leaderNodeId,
          acknowledgedLeaderId: electionState.leaderNodeId,
          epoch: electionState.epoch,
          fencingToken: electionState.fencingToken,
          healthScore: localHealth.score,
          healthStatus: localHealth.status,
          syncReady,
          configHash,
          stableHealthySinceMs,
          stableHealthyDurationMs,
          serverTimeMs: nowMs,
        },
      };
    });

    if (out.steppedDownInfo) {
      const { peerId, adoptedLeaderId, epoch, nowMs } = out.steppedDownInfo;
      await releaseWitnessLeaseIfHeld(nowMs);
      await audit('LEADER_STEP_DOWN', `Stepped down after receiving higher epoch (${epoch}, leader="${adoptedLeaderId}") from "${peerId}".`, {
        severity: 'warning',
        metadata: { peerId, adoptedLeaderId, epoch },
      });
    }

    return out.response;
  }

  async function handleIncomingStateSync(payload = {}, { fromNodeId = null, nowMs: explicitNow } = {}) {
    const out = await runSerialized(async () => {
      const nowMs = Number.isFinite(explicitNow) ? explicitNow : ports.clock.nowMs();
      const authNodeId = typeof fromNodeId === 'string' ? fromNodeId.trim() : '';
      const payloadNodeId = String(payload?.senderNodeId || payload?.nodeId || '').trim();
      if (authNodeId && payloadNodeId && payloadNodeId !== authNodeId) {
        return {
          response: {
            ok: false,
            code: 'NODE_ID_MISMATCH',
            error: 'State sync senderNodeId does not match authenticated node',
          },
        };
      }
      const peerId = authNodeId || payloadNodeId;
      if (isClusterEnabled() && peerId && !isConfiguredNode(peerId)) {
        return { response: { ok: false, code: 'UNKNOWN_NODE', error: `Node "${peerId}" is not in cluster membership` } };
      }

      const incomingEpoch = Number.isInteger(payload.epoch) ? payload.epoch : 0;

      if (incomingEpoch < electionState.epoch) {
        return {
          response: {
            ok: false,
            code: 'STALE_EPOCH_FENCED',
            error: `Rejected state sync from stale epoch ${incomingEpoch} (local epoch ${electionState.epoch})`,
            epoch: electionState.epoch,
          },
        };
      }

      if (payload.configHash && payload.configHash !== configHash) {
        configMismatch = true;
        return {
          response: {
            ok: false,
            code: 'CONFIG_HASH_MISMATCH',
            error: 'State sync rejected due to cluster configHash mismatch',
            configHash,
          },
        };
      }

      // H-02: Reject non-leader / equal-epoch state sync on an ACTIVE_LEADER (hot/warm standby)
      if (
        electionState.state === 'ACTIVE_LEADER' &&
        incomingEpoch === electionState.epoch &&
        config.mode !== 'active-active'
      ) {
        return {
          response: {
            ok: false,
            code: 'ACTIVE_LEADER_REJECTS_SYNC',
            error: `Active leader "${localNodeId}" rejected equal-epoch (${incomingEpoch}) state sync from "${peerId || 'unknown'}"`,
            epoch: electionState.epoch,
          },
        };
      }

      let steppedDownInfo = null;
      // H-02: Step down immediately if incomingEpoch > electionState.epoch before applying leader state
      if (incomingEpoch > electionState.epoch) {
        const wasLeader = electionState.isLeader;
        const nextLeaderId = peerId || electionState.leaderNodeId;
        electionState = {
          ...electionState,
          epoch: incomingEpoch,
          ...(wasLeader
            ? {
                state: syncReady ? 'STANDBY_READY' : 'SYNCING',
                leaderNodeId: nextLeaderId,
                isLeader: false,
                canWrite: false,
                fencingToken: config.mode === 'active-active'
                  ? `${incomingEpoch}:${nextLeaderId}:s${electionState.shardEpoch || 1}`
                  : `${incomingEpoch}:${nextLeaderId}`,
                reason: 'stepped_down_higher_epoch_sync',
              }
            : {}),
        };
        stateGeneration += 1;
        if (wasLeader) {
          await reconcileOwnership(nowMs);
          steppedDownInfo = { peerId, epoch: incomingEpoch, nowMs };
        }
      }

      let applied = 0;
      let snapshotAppliedOk = false;
      if (payload.snapshot && typeof payload.snapshot === 'object') {
        const res = await ports.stateReplication.applySnapshot(payload.snapshot, { projectId });
        if (res?.ok !== false) {
          applied += 1;
          snapshotAppliedOk = true;
        }
      }
      if (Array.isArray(payload.items) && payload.items.length > 0) {
        const res = await ports.stateReplication.applyDeltaBatch(payload.items, { projectId });
        applied += Number(res?.applied || 0);
      }

      const prevObs = peerId ? peerObservations.get(peerId) : null;
      if (peerId) {
        recordPeerObservation(peerId, {
          epoch: incomingEpoch,
          ...(payload.senderState ? { state: payload.senderState } : {}),
          configHash: payload.configHash,
          timestampMs: payload.timestampMs,
        }, nowMs);
      }

      lastSyncReceivedAtMs = nowMs;

      // H-02: Only mark syncReady=true when snapshot applied cleanly from a valid leader (or highest-epoch ready peer)
      // with matching configHash!
      const senderIsValidLeaderOrReadyPeer = Boolean(
        payload.senderState === 'ACTIVE_LEADER' ||
        (peerId && peerId === electionState.leaderNodeId) ||
        prevObs?.state === 'ACTIVE_LEADER' ||
        (!electionState.leaderNodeId && prevObs?.syncReady === true)
      );
      const hashMatched = !payload.configHash || payload.configHash === configHash;
      if (!syncReady && snapshotAppliedOk && hashMatched && senderIsValidLeaderOrReadyPeer) {
        syncReady = true;
        configMismatch = false;
        lastCatchupAtMs = nowMs;
      }

      return {
        steppedDownInfo,
        response: {
          ok: true,
          applied,
          acked: applied,
          nodeId: localNodeId,
          epoch: electionState.epoch,
          serverTimeMs: nowMs,
        },
      };
    });

    if (out.steppedDownInfo) {
      const { peerId, epoch, nowMs } = out.steppedDownInfo;
      await releaseWitnessLeaseIfHeld(nowMs);
      await audit('LEADER_STEP_DOWN', `Stepped down on higher-epoch (${epoch}) state sync from "${peerId || 'peer'}".`, {
        severity: 'warning',
        metadata: { peerId, epoch },
      });
    }

    return out.response;
  }

  async function handleIncomingSnapshotRequest(query = {}, { fromNodeId = null, nowMs: explicitNow } = {}) {
    const nowMs = Number.isFinite(explicitNow) ? explicitNow : ports.clock.nowMs();
    const reqProjectId = String(query?.projectId || projectId || '').trim();
    const snapshot = await ports.stateReplication.captureSnapshot({ projectId: reqProjectId });
    return {
      ok: true,
      nodeId: localNodeId,
      fromNodeId,
      epoch: electionState.epoch,
      fencingToken: electionState.fencingToken,
      configHash,
      serverTimeMs: nowMs,
      snapshot,
    };
  }

  async function handleIncomingSwitchover(payload = {}, { fromNodeId = null, nowMs: explicitNow } = {}) {
    const nowMs = Number.isFinite(explicitNow) ? explicitNow : ports.clock.nowMs();
    const prep = await runSerialized(async () => {
      const targetNodeId = String(payload?.targetNodeId || '').trim();
      if (!targetNodeId) {
        return { errorRes: { ok: false, code: 'MISSING_TARGET_NODE', error: 'targetNodeId is required' } };
      }
      const targetExists = config.nodes.some((n) => n.id === targetNodeId);
      if (!targetExists) {
        return { errorRes: { ok: false, code: 'UNKNOWN_TARGET_NODE', error: `Unknown target node "${targetNodeId}"` } };
      }

      const incomingEpoch = Number.isInteger(payload?.epoch) ? payload.epoch : electionState.epoch;
      if (incomingEpoch < electionState.epoch) {
        return { errorRes: { ok: false, code: 'STALE_EPOCH_FENCED', error: 'Stale switchover epoch rejected' } };
      }

      const wasLeaderSteppingDown = electionState.isLeader && targetNodeId !== localNodeId;
      if (wasLeaderSteppingDown) {
        electionState = {
          ...electionState,
          state: syncReady ? 'STANDBY_READY' : 'SYNCING',
          leaderNodeId: targetNodeId,
          isLeader: false,
          canWrite: false,
          epoch: Math.max(electionState.epoch, incomingEpoch),
          reason: 'manual_switchover_step_down',
        };
        stateGeneration += 1;
        await reconcileOwnership(nowMs);
      }

      manualSwitchTargetId = targetNodeId;
      manualSwitchEpochHint = Math.max(manualSwitchEpochHint, incomingEpoch);
      return { targetNodeId, incomingEpoch, wasLeaderSteppingDown };
    });

    if (prep.errorRes) return prep.errorRes;

    if (prep.wasLeaderSteppingDown) {
      await pushLiveStateSync(nowMs);
      await releaseWitnessLeaseIfHeld(nowMs);
    }

    await audit('SWITCHOVER_RECEIVED', `Received switchover notice targeting "${prep.targetNodeId}" from "${fromNodeId || 'peer'}".`, {
      actor: payload?.actor || fromNodeId || 'peer',
      metadata: { targetNodeId: prep.targetNodeId, fromNodeId, epoch: prep.incomingEpoch },
    });

    // Run a guaranteed fresh tick (never silently dropped even if a periodic tick was in-flight!)
    await tick({ forceFresh: true });
    return {
      ok: true,
      nodeId: localNodeId,
      state: electionState.state,
      leaderNodeId: electionState.leaderNodeId,
      acknowledgedLeaderId: electionState.leaderNodeId,
      epoch: electionState.epoch,
      serverTimeMs: nowMs,
    };
  }

  function handleIncomingCommand(payload = {}, { fromNodeId = null } = {}) {
    const commandType = String(payload?.type || '').trim();
    if (commandType === 'failback') {
      return requestManualFailback(payload?.actor || fromNodeId || 'peer');
    }
    if (commandType === 'switchover' && payload?.targetNodeId) {
      return handleIncomingSwitchover(payload, { fromNodeId });
    }
    return Promise.resolve({
      ok: false,
      code: 'UNSUPPORTED_COMMAND',
      error: `Unsupported peer command "${commandType}"`,
    });
  }

  // ── Operator Actions ────────────────────────────────────────────────────────

  async function requestManualSwitchover(targetNodeId, actor = 'admin') {
    const nowMs = ports.clock.nowMs();
    const prep = await runSerialized(async () => {
      if (!isClusterEnabled()) {
        return { errorRes: { ok: false, code: 'REDUNDANCY_DISABLED', error: 'Redundancy is not enabled in standalone mode' } };
      }

      const targetId = String(targetNodeId || '').trim();
      if (!targetId) {
        return { errorRes: { ok: false, code: 'MISSING_TARGET_NODE', error: 'targetNodeId is required' } };
      }

      const targetDef = config.nodes.find((n) => n.id === targetId);
      if (!targetDef) {
        return { errorRes: { ok: false, code: 'UNKNOWN_TARGET_NODE', error: `Node "${targetId}" is not in cluster config` } };
      }

      if (targetId !== localNodeId) {
        const obs = peerObservations.get(targetId);
        const failoverTimeoutMs = config.failoverTimeoutMs ?? 4000;
        const isFresh = obs && obs.reachable && (obs.lastSeenMs === undefined || (nowMs - obs.lastSeenMs) <= failoverTimeoutMs);
        if (!isFresh) {
          return { errorRes: { ok: false, code: 'TARGET_UNREACHABLE', error: `Target node "${targetId}" is currently unreachable` } };
        }
        if (obs.syncReady === false) {
          return { errorRes: { ok: false, code: 'TARGET_NOT_SYNC_READY', error: `Target node "${targetId}" has not finished catch-up sync` } };
        }
        if (obs.configMatched === false) {
          return { errorRes: { ok: false, code: 'TARGET_CONFIG_MISMATCH', error: `Target node "${targetId}" has a mismatched cluster config` } };
        }
      } else if (!syncReady) {
        return { errorRes: { ok: false, code: 'LOCAL_NOT_SYNC_READY', error: 'Local node has not finished catch-up sync' } };
      }

      const nextEpochHint = electionState.epoch + 1;
      const wasLeaderSteppingDown = electionState.isLeader && targetId !== localNodeId;
      if (wasLeaderSteppingDown) {
        electionState = {
          ...electionState,
          state: syncReady ? 'STANDBY_READY' : 'SYNCING',
          leaderNodeId: targetId,
          isLeader: false,
          canWrite: false,
          reason: 'manual_switchover_step_down',
        };
        stateGeneration += 1;
        await reconcileOwnership(nowMs);
      }

      manualSwitchTargetId = targetId;
      manualSwitchEpochHint = Math.max(manualSwitchEpochHint, nextEpochHint);

      return {
        targetId,
        nextEpochHint,
        wasLeaderSteppingDown,
        peers: getPeerNodes(),
        clusterId: config.clusterId,
      };
    });

    if (prep.errorRes) return prep.errorRes;

    // Outside opChain: flush final state, release witness lease, and send switchover notice to peers
    if (prep.wasLeaderSteppingDown) {
      await pushLiveStateSync(nowMs);
      await releaseWitnessLeaseIfHeld(nowMs);
    }

    const notice = {
      clusterId: prep.clusterId,
      targetNodeId: prep.targetId,
      epoch: prep.nextEpochHint,
      actor,
      timestampMs: nowMs,
    };

    const swResults = await Promise.allSettled(
      prep.peers.map(async (peer) => ({
        peer,
        res: await ports.peerTransport.requestSwitchover(peer, notice),
      }))
    );

    await runSerialized(() => {
      const obsNow = ports.clock.nowMs();
      for (const settled of swResults) {
        if (settled.status !== 'fulfilled') continue;
        const { peer, res } = settled.value;
        if (res?.ok && res.response) {
          recordPeerObservation(peer.id, res.response, obsNow);
        }
      }
    });

    await audit('MANUAL_SWITCHOVER', `Operator "${actor}" initiated manual switchover to "${prep.targetId}".`, {
      actor,
      metadata: { targetNodeId: prep.targetId, requestedEpoch: prep.nextEpochHint },
    });

    // Run a guaranteed fresh tick (never silently dropped even if a periodic tick was in-flight!)
    await tick({ forceFresh: true });

    return {
      ok: true,
      targetNodeId: prep.targetId,
      leaderNodeId: electionState.leaderNodeId,
      state: electionState.state,
      epoch: electionState.epoch,
      fencingToken: electionState.fencingToken,
    };
  }

  async function requestManualFailback(actor = 'admin') {
    const nowMs = ports.clock.nowMs();
    const prep = await runSerialized(async () => {
      if (!isClusterEnabled()) {
        return { errorRes: { ok: false, code: 'REDUNDANCY_DISABLED', error: 'Redundancy is not enabled in standalone mode' } };
      }

      const prevLeader = electionState.leaderNodeId;
      let wasLeaderSteppingDown = false;

      if (electionState.isLeader) {
        const localDef = config.nodes.find((n) => n.id === localNodeId);
        const localPrio = localDef?.priority ?? 1000;
        const minHealthy = config.health?.minHealthyScore ?? 60;
        const higherPeer = getPeerNodes()
          .filter((p) => {
            const obs = peerObservations.get(p.id);
            return Boolean(
              obs &&
              obs.reachable &&
              obs.syncReady &&
              obs.configMatched !== false &&
              (obs.healthScore ?? 0) >= minHealthy &&
              p.priority < localPrio
            );
          })
          .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))[0];

        if (higherPeer) {
          wasLeaderSteppingDown = true;
          electionState = {
            ...electionState,
            state: syncReady ? 'STANDBY_READY' : 'SYNCING',
            leaderNodeId: higherPeer.id,
            isLeader: false,
            canWrite: false,
            reason: 'manual_failback_step_down',
          };
          stateGeneration += 1;
          await reconcileOwnership(nowMs);
        }
      }

      manualFailbackRequested = true;
      return { prevLeader, wasLeaderSteppingDown, peers: getPeerNodes(), clusterId: config.clusterId };
    });

    if (prep.errorRes) return prep.errorRes;

    if (prep.wasLeaderSteppingDown) {
      await pushLiveStateSync(nowMs);
      await releaseWitnessLeaseIfHeld(nowMs);
    }

    await audit('MANUAL_FAILBACK', `Operator "${actor}" requested manual failback to highest-priority healthy node.`, {
      actor,
      metadata: { previousLeader: prep.prevLeader },
    });

    await tick({ forceFresh: true });

    if (electionState.leaderNodeId) {
      const notifyNowMs = ports.clock.nowMs();
      await Promise.allSettled(
        prep.peers.map((peer) =>
          ports.peerTransport.requestSwitchover(peer, {
            clusterId: prep.clusterId,
            targetNodeId: electionState.leaderNodeId,
            epoch: electionState.epoch,
            actor,
            timestampMs: notifyNowMs,
          })
        )
      );
    }

    return {
      ok: true,
      leaderNodeId: electionState.leaderNodeId,
      state: electionState.state,
      epoch: electionState.epoch,
      fencingToken: electionState.fencingToken,
    };
  }

  // ── Store-and-Forward Spool ─────────────────────────────────────────────────

  async function enqueueOfflineRecord(record) {
    if (config.storeAndForward?.enabled === false) {
      return { accepted: false, duplicate: false, evicted: 0, reason: 'store_and_forward_disabled' };
    }
    const nowMs = ports.clock.nowMs();
    return ports.spoolStorage.enqueue({
      ...record,
      sourceNodeId: record?.sourceNodeId || localNodeId,
      sourceTimestampMs: Number.isFinite(Number(record?.sourceTimestampMs))
        ? Number(record.sourceTimestampMs)
        : nowMs,
    });
  }

  async function flushSpool({ maxBatch } = {}) {
    if (flushInFlightPromise) {
      return flushInFlightPromise;
    }

    flushInFlightPromise = (async () => {
      const batchSize = Number.isInteger(maxBatch) && maxBatch > 0
        ? maxBatch
        : (config.storeAndForward?.backfillBatchSize ?? 200);

      const batch = await ports.spoolStorage.peekBatch(batchSize);
      if (!Array.isArray(batch) || batch.length === 0) {
        const st = await ports.spoolStorage.stats();
        return { ok: true, flushed: 0, remaining: st.totalItems };
      }

      const applyRes = await ports.stateReplication.applyDeltaBatch(batch, { projectId });
      if (!applyRes || applyRes.ok === false) {
        const st = await ports.spoolStorage.stats();
        return { ok: false, flushed: 0, remaining: st.totalItems, error: applyRes?.error || 'Backfill apply failed' };
      }

      // Replicate backfilled items to reachable peers if leader
      if (isClusterEnabled() && electionState.isLeader) {
        const nowMs = ports.clock.nowMs();
        const peers = getPeerNodes().filter((p) => peerObservations.get(p.id)?.reachable);
        if (peers.length > 0) {
          await Promise.allSettled(
            peers.map((peer) =>
              ports.peerTransport.pushReplicationBatch(peer, {
                clusterId: config.clusterId,
                projectId,
                senderNodeId: localNodeId,
                senderState: electionState.state,
                epoch: electionState.epoch,
                fencingToken: electionState.fencingToken,
                configHash,
                timestampMs: nowMs,
                items: batch,
              })
            )
          );
        }
      }

      const keys = batch.map((item) => item.idempotencyKey);
      const acked = await ports.spoolStorage.ackBatch(keys);
      const afterStats = await ports.spoolStorage.stats();

      return {
        ok: true,
        flushed: acked,
        remaining: afterStats.totalItems,
      };
    })();

    try {
      return await flushInFlightPromise;
    } finally {
      flushInFlightPromise = null;
    }
  }

  async function getSpoolStats() {
    return ports.spoolStorage.stats();
  }

  // ── Status, Discovery Health & Policy Contract ──────────────────────────────

  function getPublicHealth() {
    const peerStatusById = new Map((electionState.peerStatuses || []).map((p) => [p.nodeId, p]));
    const nodes = (config.nodes || []).map((node) => {
      const isSelf = node.id === localNodeId;
      if (isSelf) {
        return {
          id: node.id,
          name: node.name || node.id,
          baseUrl: node.baseUrl,
          status: electionState.state,
          role: electionState.leaderNodeId === node.id ? 'leader' : 'standby',
          reachable: true,
        };
      }
      const obs = peerObservations.get(node.id);
      const ps = peerStatusById.get(node.id);
      const reachable = ps ? Boolean(ps.reachable) : Boolean(obs?.reachable);
      return {
        id: node.id,
        name: node.name || node.id,
        baseUrl: node.baseUrl,
        status: obs?.state || (reachable ? 'UNKNOWN' : 'OFFLINE'),
        role: electionState.leaderNodeId === node.id ? 'leader' : 'standby',
        reachable,
      };
    });

    // L-04: Minimal pre-auth discovery payload (no internal healthScore or sensitive diagnostics)
    return {
      ok: true,
      enabled: isClusterEnabled(),
      nodeId: localNodeId,
      mode: config.mode,
      state: electionState.state,
      clusterHealthMode: electionState.clusterHealthMode,
      leaderNodeId: electionState.leaderNodeId,
      leaderBaseUrl: findNodeBaseUrl(electionState.leaderNodeId),
      epoch: electionState.epoch,
      routeReadOnlyToStandby: Boolean(config.clientLoadBalancing?.routeReadOnlyToStandby),
      nodes,
    };
  }

  async function getStatus() {
    const nowMs = ports.clock.nowMs();
    const spoolStats = await ports.spoolStorage.stats();
    const peerStatusById = new Map((electionState.peerStatuses || []).map((p) => [p.nodeId, p]));

    const nodes = (config.nodes || []).map((node) => {
      const isSelf = node.id === localNodeId;
      if (isSelf) {
        return {
          id: node.id,
          name: node.name,
          priority: node.priority,
          group: node.group || '',
          baseUrl: node.baseUrl,
          syncUrl: node.syncUrl || '',
          isLocal: true,
          isLeader: electionState.leaderNodeId === node.id,
          reachable: true,
          state: electionState.state,
          healthScore: localHealth.score,
          healthStatus: localHealth.status,
          healthReasons: localHealth.reasons,
          syncReady,
          configMatched: !configMismatch,
          viaSync: null,
          viaPlant: true,
          latencyMs: 0,
          clockDriftMs: 0,
          epoch: electionState.epoch,
          lastSeenMs: nowMs,
        };
      }

      const obs = peerObservations.get(node.id);
      const ps = peerStatusById.get(node.id);
      return {
        id: node.id,
        name: node.name,
        priority: node.priority,
        group: node.group || '',
        baseUrl: node.baseUrl,
        syncUrl: node.syncUrl || '',
        isLocal: false,
        isLeader: electionState.leaderNodeId === node.id,
        reachable: ps ? ps.reachable : Boolean(obs?.reachable),
        state: obs?.state || (ps?.reachable ? 'UNKNOWN' : 'OFFLINE'),
        healthScore: ps ? ps.healthScore : (obs?.healthScore ?? 0),
        healthStatus: ps ? ps.healthStatus : (obs?.healthStatus ?? 'critical'),
        syncReady: ps ? ps.syncReady : Boolean(obs?.syncReady),
        configMatched: ps ? ps.configMatched : (obs?.configMatched ?? true),
        viaSync: obs?.syncConfigured ? Boolean(obs.viaSync) : null,
        viaPlant: obs ? Boolean(obs.viaPlant) : false,
        latencyMs: obs?.latencyMs ?? null,
        clockDriftMs: ps ? ps.clockDriftMs : Math.abs(obs?.clockOffsetMs ?? 0),
        epoch: ps ? ps.epoch : (obs?.epoch ?? 0),
        lastSeenMs: obs?.lastSeenMs ?? null,
      };
    });

    return {
      ok: true,
      enabled: isClusterEnabled(),
      mode: config.mode,
      runtimeMode: mode,
      started,
      clusterId: config.clusterId,
      projectId,
      localNodeId,
      identityError,
      state: electionState.state,
      clusterHealthMode: electionState.clusterHealthMode,
      leaderNodeId: electionState.leaderNodeId,
      isLeader: electionState.isLeader,
      canWrite: electionState.canWrite,
      epoch: electionState.epoch,
      fencingToken: electionState.fencingToken,
      syncReady,
      configHash,
      configMismatch,
      quorum: electionState.quorum,
      quorumWarning: electionState.quorumWarning,
      fencedReason: electionState.fencedReason,
      reason: electionState.reason,
      maxClockDriftMs: electionState.maxClockDriftMs,
      clockDriftWarning: electionState.clockDriftWarning,
      localHealth: {
        score: localHealth.score,
        status: localHealth.status,
        reasons: localHealth.reasons,
      },
      witness: { ...witnessStatus },
      nodes,
      sharding: {
        ownedDeviceIds: ownershipState.ownedDeviceIds,
        pollableDeviceIds: ownershipState.pollableDeviceIds,
        assignments: ownershipState.assignments,
      },
      spool: spoolStats,
      sync: {
        lastSyncSentAtMs,
        lastSyncReceivedAtMs,
        lastCatchupAtMs,
      },
      config: stripSecretsForExport(config),
      updatedAtMs: lastTickAtMs ?? nowMs,
    };
  }

  function findNodeBaseUrl(nodeId) {
    if (!nodeId || !Array.isArray(config.nodes)) return null;
    const found = config.nodes.find((n) => n && n.id === nodeId);
    return found?.baseUrl || null;
  }

  function getPolicy() {
    return {
      isEnabled() {
        return isClusterEnabled();
      },
      isNodeLeader() {
        if (!isClusterEnabled()) return true;
        return Boolean(electionState.isLeader);
      },
      isDeviceOwned(projectIdOrDeviceId, maybeDeviceId) {
        const deviceId = maybeDeviceId !== undefined ? maybeDeviceId : projectIdOrDeviceId;
        const resolved = resolveDeviceOwnership({
          config,
          electionState,
          localNodeId,
          deviceId,
        });
        return Boolean(resolved.isLocalOwner);
      },
      canPollDevice(projectIdOrDeviceId, maybeDeviceId) {
        const deviceId = maybeDeviceId !== undefined ? maybeDeviceId : projectIdOrDeviceId;
        const resolved = resolveDeviceOwnership({
          config,
          electionState,
          localNodeId,
          deviceId,
        });
        return Boolean(resolved.canPoll);
      },
      getOwnerForDevice(projectIdOrDeviceId, maybeDeviceId) {
        const deviceId = maybeDeviceId !== undefined ? maybeDeviceId : projectIdOrDeviceId;
        const resolved = resolveDeviceOwnership({
          config,
          electionState,
          localNodeId,
          deviceId,
        });
        return {
          ...resolved,
          ownerBaseUrl: findNodeBaseUrl(resolved.ownerNodeId),
        };
      },
      getFencingToken() {
        return electionState.fencingToken ?? null;
      },
      assertWriteFence(arg = null) {
        if (!isClusterEnabled()) {
          return {
            ok: true,
            fencingToken: electionState.fencingToken,
            epoch: electionState.epoch,
            leaderNodeId: localNodeId,
            ownerNodeId: localNodeId,
          };
        }

        const expectedToken = typeof arg === 'string'
          ? arg
          : (arg && typeof arg === 'object' ? (arg.fencingToken || arg.expectedToken || null) : null);
        const deviceId = arg && typeof arg === 'object' && arg.deviceId !== undefined && arg.deviceId !== null
          ? String(arg.deviceId)
          : null;

        if (electionState.state === 'FENCED') {
          return {
            ok: false,
            code: 'WRITE_FENCED',
            error: `Write rejected: node "${localNodeId}" is FENCED (${electionState.fencedReason || 'quorum_lost'}).`,
            state: electionState.state,
            fencedReason: electionState.fencedReason,
            leaderNodeId: null,
            ownerNodeId: null,
            ownerBaseUrl: null,
          };
        }

        if (deviceId && config.mode === 'active-active') {
          const resolved = resolveDeviceOwnership({
            config,
            electionState,
            localNodeId,
            deviceId,
          });
          if (!resolved.canWrite) {
            return {
              ok: false,
              code: 'WRITE_FENCED',
              error: `Write rejected: device "${deviceId}" is owned by "${resolved.ownerNodeId || 'none'}", not local node "${localNodeId}".`,
              state: electionState.state,
              leaderNodeId: electionState.leaderNodeId,
              ownerNodeId: resolved.ownerNodeId,
              ownerBaseUrl: findNodeBaseUrl(resolved.ownerNodeId),
            };
          }
        } else if (!electionState.canWrite) {
          return {
            ok: false,
            code: 'WRITE_FENCED',
            error: `Write rejected: node "${localNodeId}" is in "${electionState.state}" state (leader is "${electionState.leaderNodeId || 'none'}").`,
            state: electionState.state,
            leaderNodeId: electionState.leaderNodeId,
            ownerNodeId: electionState.leaderNodeId,
            ownerBaseUrl: findNodeBaseUrl(electionState.leaderNodeId),
          };
        }

        if (expectedToken && electionState.fencingToken && expectedToken !== electionState.fencingToken) {
          return {
            ok: false,
            code: 'FENCING_TOKEN_MISMATCH',
            error: `Write rejected: stale fencing token "${expectedToken}" (current "${electionState.fencingToken}").`,
            expectedToken,
            currentToken: electionState.fencingToken,
            leaderNodeId: electionState.leaderNodeId,
            ownerNodeId: electionState.leaderNodeId,
            ownerBaseUrl: findNodeBaseUrl(electionState.leaderNodeId),
          };
        }

        return {
          ok: true,
          fencingToken: electionState.fencingToken,
          epoch: electionState.epoch,
          leaderNodeId: electionState.leaderNodeId,
          ownerNodeId: localNodeId,
        };
      },
      shouldRunBackgroundTasks() {
        if (!isClusterEnabled()) return true;
        return Boolean(electionState.isLeader);
      },
      getAllowedCorsOrigins() {
        return [...allowedPeerOrigins(config, { includeSyncUrls: false })];
      },
      enqueueSpoolRecord(record) {
        return enqueueOfflineRecord(record);
      },
    };
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => {
      subscribers.delete(fn);
    };
  }

  function updateConfig(nextRaw, { localNodeId: nextNodeId, identityError: nextIdentityError } = {}) {
    return runSerialized(async () => {
      const prevHeartbeatMs = activeHeartbeatIntervalMs;
      applyNormalizedConfig(nextRaw);
      if (nextNodeId !== undefined) {
        localNodeId = String(nextNodeId || 'standalone-local').trim();
      }
      if (nextIdentityError !== undefined) {
        identityError = nextIdentityError ? String(nextIdentityError) : null;
      }

      // H-07: Prune removed peers (and localNodeId) from peerObservations
      const validPeerIds = new Set(getPeerNodes().map((n) => n.id));
      for (const existingPeerId of [...peerObservations.keys()]) {
        if (!validPeerIds.has(existingPeerId)) {
          peerObservations.delete(existingPeerId);
        }
      }

      witnessStatus = {
        ...witnessStatus,
        enabled: Boolean(config.witness && config.witness.mode !== 'none'),
        mode: config.witness?.mode || 'none',
      };

      const nowMs = ports.clock.nowMs();
      if (!isClusterEnabled()) {
        if (started) stop();
        syncReady = true;
        configMismatch = false;
        electionState = evaluateClusterElection({
          config,
          localNodeId,
          nowMs,
          currentState: electionState,
          localHealth,
          peers: [],
          witnessVote: false,
        });
        await reconcileOwnership(nowMs);
      } else if (started) {
        const desiredHeartbeatMs = Math.max(200, Number(config.heartbeatIntervalMs || 1000));
        if (desiredHeartbeatMs !== prevHeartbeatMs) {
          armHeartbeatTimer();
        }
      }

      return { config: stripSecretsForExport(config), configHash };
    });
  }

  return {
    start,
    stop,
    tick,
    handleIncomingHeartbeat,
    handleIncomingStateSync,
    handleIncomingSnapshotRequest,
    handleIncomingSwitchover,
    handleIncomingCommand,
    requestManualSwitchover,
    requestManualFailback,
    enqueueOfflineRecord,
    flushSpool,
    getSpoolStats,
    getStatus,
    getPublicHealth,
    getPolicy,
    subscribe,
    updateConfig,
    getConfig: () => stripSecretsForExport(config),
    getConfigHash: () => configHash,
    getLocalNodeId: () => localNodeId,
  };
}
