// Pure Domain N-Node Election, Quorum & Split-Brain Fencing Engine
// ZERO I/O, ZERO external dependencies.

import { computeConfigHash } from './schema.mjs';

const HEALTH_TIER_RANK = Object.freeze({
  healthy: 3,
  degraded: 2,
  critical: 1,
});

export function calculateQuorum(nodeCount, witnessEnabled) {
  const safeNodes = Number.isFinite(nodeCount) ? Math.max(0, Math.trunc(nodeCount)) : 0;
  const totalVoters = safeNodes + (witnessEnabled ? 1 : 0);
  const quorumRequired = Math.floor(totalVoters / 2) + 1;
  return { totalVoters, quorumRequired };
}

function normalizePeersMap(peers) {
  const map = new Map();
  if (!peers) return map;
  if (peers instanceof Map) {
    for (const [k, v] of peers.entries()) {
      if (v && typeof v === 'object') map.set(v.nodeId || v.id || k, v);
    }
    return map;
  }
  if (Array.isArray(peers)) {
    for (const p of peers) {
      if (p && typeof p === 'object') {
        const id = p.nodeId || p.id;
        if (id) map.set(id, p);
      }
    }
    return map;
  }
  if (typeof peers === 'object') {
    for (const key of Object.keys(peers)) {
      const p = peers[key];
      if (p && typeof p === 'object') {
        map.set(p.nodeId || p.id || key, p);
      }
    }
  }
  return map;
}

function classifyHealthStatus(score, minHealthyScore, degradedScore, explicitStatus) {
  if (explicitStatus && Object.prototype.hasOwnProperty.call(HEALTH_TIER_RANK, explicitStatus)) {
    return explicitStatus;
  }
  if (score < minHealthyScore) return 'critical';
  if (score < degradedScore) return 'degraded';
  return 'healthy';
}

function compareCandidates(a, b) {
  if (a.isHealthy !== b.isHealthy) return a.isHealthy ? -1 : 1;
  if (a.syncReady !== b.syncReady) return a.syncReady ? -1 : 1;
  const tierDiff = (HEALTH_TIER_RANK[b.status] || 0) - (HEALTH_TIER_RANK[a.status] || 0);
  if (tierDiff !== 0) return tierDiff;
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.id.localeCompare(b.id);
}

export function evaluateClusterElection({
  config,
  localNodeId,
  nowMs = Date.now(),
  currentState = {},
  localHealth = {},
  peers = [],
  witnessVote = null,
  manualSwitchTargetId = null,
  manualFailbackRequested = false,
}) {
  const currentEpoch = Number.isInteger(currentState?.epoch) && currentState.epoch >= 0
    ? currentState.epoch
    : 0;

  if (!config?.enabled || config.mode === 'standalone') {
    const epoch = currentEpoch > 0 ? currentEpoch : 1;
    return {
      state: 'STANDALONE',
      clusterHealthMode: 'STANDALONE',
      localNodeId,
      leaderNodeId: localNodeId,
      isLeader: true,
      canWrite: true,
      epoch,
      fencingToken: `${epoch}:${localNodeId}`,
      quorum: { totalVoters: 1, quorumRequired: 1, votes: 1, hasQuorum: true },
      quorumWarning: null,
      fencedReason: null,
      maxClockDriftMs: 0,
      clockDriftWarning: false,
      eligibleNodeIds: [localNodeId],
      reachablePeerIds: [],
      peerStatuses: [],
      reason: 'standalone_mode',
    };
  }

  const nodes = Array.isArray(config.nodes) ? config.nodes : [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const localNodeDef = nodeById.get(localNodeId) || { id: localNodeId, priority: 1000 };

  const minHealthyScore = config.health?.minHealthyScore ?? 60;
  const degradedScore = config.health?.degradedScore ?? 80;
  const failoverTimeoutMs = config.failoverTimeoutMs ?? 4000;
  const failbackPolicy = config.failbackPolicy ?? 'manual';
  const failbackHoldDownMs = config.failbackHoldDownMs ?? 60000;
  const clockDriftWarnMs = config.clockDriftWarnMs ?? 1000;
  const localConfigHash = currentState?.configHash || computeConfigHash(config);
  const isGatewayTcpWitness = Boolean(config.witness && config.witness.mode === 'gateway-tcp');
  // gateway-tcp is a non-exclusive reachability probe — NEVER treat it as an exclusive split-brain quorum voter!
  const witnessEnabled = Boolean(
    config.witness &&
    config.witness.mode &&
    config.witness.mode !== 'none' &&
    !isGatewayTcpWitness
  );

  const { totalVoters, quorumRequired } = calculateQuorum(nodes.length, witnessEnabled);
  const peerMap = normalizePeersMap(peers);

  const localProcessHealthy = localHealth?.processHealthy !== false && (localHealth?.score ?? 100) > 0;
  const localScore = typeof localHealth?.score === 'number' && Number.isFinite(localHealth.score)
    ? localHealth.score
    : (localProcessHealthy ? 100 : 0);
  const localStatus = classifyHealthStatus(localScore, minHealthyScore, degradedScore, localHealth?.status);
  const localSyncReady = currentState?.syncReady !== false && currentState?.configMatched !== false;
  const localStableHealthySinceMs =
    currentState?.stableHealthySinceMs ?? localHealth?.stableHealthySinceMs ?? null;
  const localStableHealthyDurationMs =
    typeof currentState?.stableHealthyDurationMs === 'number' && Number.isFinite(currentState.stableHealthyDurationMs)
      ? Math.max(0, currentState.stableHealthyDurationMs)
      : (typeof localStableHealthySinceMs === 'number' && Number.isFinite(localStableHealthySinceMs)
          ? Math.max(0, nowMs - localStableHealthySinceMs)
          : null);

  let maxClockDriftMs = 0;
  let maxPeerEpoch = 0;
  const activeLeaderPeers = [];
  const reportedLeaderPeers = [];
  const dissentingPeers = [];
  const reachablePeerIds = [];
  const reachableConfigMatchedPeers = [];
  const peerStatuses = [];
  let hasSyncingPeer = false;

  for (const node of nodes) {
    if (node.id === localNodeId) continue;
    const obs = peerMap.get(node.id) || null;
    const withinTimeout = obs !== null && (
      obs.lastSeenMs === undefined ||
      obs.lastSeenMs === null ||
      (nowMs - obs.lastSeenMs) <= failoverTimeoutMs
    );
    const peerProcessHealthy = obs !== null && obs.processHealthy !== false;
    const reachable = obs !== null && obs.reachable !== false && withinTimeout && peerProcessHealthy;

    const configMatched = obs !== null
      && obs.configMatched !== false
      && (obs.configHash === undefined || obs.configHash === null || obs.configHash === localConfigHash);

    let clockDriftMs = 0;
    if (reachable) {
      if (typeof obs.clockOffsetMs === 'number' && Number.isFinite(obs.clockOffsetMs)) {
        clockDriftMs = Math.abs(obs.clockOffsetMs);
      } else if (typeof obs.remoteTimestampMs === 'number' && Number.isFinite(obs.remoteTimestampMs)) {
        clockDriftMs = Math.abs(nowMs - obs.remoteTimestampMs);
      }
      if (clockDriftMs > maxClockDriftMs) {
        maxClockDriftMs = clockDriftMs;
      }
      reachablePeerIds.push(node.id);
    }

    const peerScore = obs && typeof obs.healthScore === 'number' && Number.isFinite(obs.healthScore)
      ? obs.healthScore
      : (obs && typeof obs.score === 'number' && Number.isFinite(obs.score) ? obs.score : (reachable ? 100 : 0));
    const peerStatus = classifyHealthStatus(peerScore, minHealthyScore, degradedScore, obs?.healthStatus || obs?.status);
    const peerSyncReady = obs ? obs.syncReady !== false : false;
    const peerEpoch = obs && Number.isInteger(obs.epoch) && obs.epoch >= 0 ? obs.epoch : 0;
    const peerReportedLeaderId = typeof obs?.acknowledgedLeaderId === 'string' && obs.acknowledgedLeaderId.trim()
      ? obs.acknowledgedLeaderId.trim()
      : (typeof obs?.leaderNodeId === 'string' && obs.leaderNodeId.trim() ? obs.leaderNodeId.trim() : null);

    if (reachable && configMatched) {
      if (peerEpoch > maxPeerEpoch) maxPeerEpoch = peerEpoch;
      if (!peerSyncReady) hasSyncingPeer = true;
      if (obs?.state === 'ACTIVE_LEADER' && peerEpoch > 0) {
        activeLeaderPeers.push({ id: node.id, epoch: peerEpoch });
      }
      // Track acknowledged/reported leader even when peer is STANDBY_READY (prevents 3-node asymmetric split-brain)
      if (peerReportedLeaderId && peerEpoch > 0 && nodeById.has(peerReportedLeaderId)) {
        reportedLeaderPeers.push({
          reporterId: node.id,
          leaderId: peerReportedLeaderId,
          epoch: peerEpoch,
          isDirectActiveLeader: obs?.state === 'ACTIVE_LEADER' && peerReportedLeaderId === node.id,
        });
      }
      const dissentsFromLocal = Boolean(
        peerReportedLeaderId &&
        peerReportedLeaderId !== localNodeId &&
        peerEpoch >= currentEpoch
      );
      if (dissentsFromLocal && nodeById.has(peerReportedLeaderId)) {
        dissentingPeers.push({
          reporterId: node.id,
          leaderId: peerReportedLeaderId,
          epoch: peerEpoch,
        });
      }

      const peerStableDurationMs =
        typeof obs?.stableHealthyDurationMs === 'number' && Number.isFinite(obs.stableHealthyDurationMs)
          ? Math.max(0, obs.stableHealthyDurationMs)
          : null;

      reachableConfigMatchedPeers.push({
        id: node.id,
        priority: node.priority,
        score: peerScore,
        status: peerStatus,
        isHealthy: peerScore >= minHealthyScore,
        syncReady: peerSyncReady,
        configMatched: true,
        stableHealthySinceMs: obs.stableHealthySinceMs ?? null,
        stableHealthyDurationMs: peerStableDurationMs,
        reportedLeaderId: peerReportedLeaderId,
        dissentsFromLocal,
        epoch: peerEpoch,
      });
    }

    peerStatuses.push({
      nodeId: node.id,
      priority: node.priority,
      reachable,
      configMatched,
      syncReady: peerSyncReady,
      healthScore: peerScore,
      healthStatus: peerStatus,
      clockDriftMs,
      epoch: peerEpoch,
      leaderNodeId: peerReportedLeaderId,
    });
  }

  const clockDriftWarning = maxClockDriftMs > clockDriftWarnMs;
  const witnessCount = witnessEnabled && witnessVote === true ? 1 : 0;
  const votes = (localProcessHealthy ? 1 : 0) + reachableConfigMatchedPeers.length + witnessCount;
  const supportingPeersForLocal = reachableConfigMatchedPeers.filter((p) => !p.dissentsFromLocal).length;
  const localLeadershipVotes = (localProcessHealthy ? 1 : 0) + supportingPeersForLocal + witnessCount;
  const isTwoNodeNoWitness = nodes.length === 2 && !witnessEnabled;
  const quorumWarning = isGatewayTcpWitness
    ? 'non_exclusive_gateway_witness'
    : (isTwoNodeNoWitness ? 'no_witness_2_node' : null);
  const baseEpoch = Math.max(currentEpoch, maxPeerEpoch);

  // Split-Brain Quorum Guard for N >= 3 voters (2 nodes + Witness, or 3+ nodes)
  const hasQuorum = totalVoters >= 3
    ? votes >= quorumRequired
    : localProcessHealthy || reachableConfigMatchedPeers.length > 0;

  if (!hasQuorum) {
    return {
      state: 'FENCED',
      clusterHealthMode: 'SPLIT_BRAIN_FENCED',
      localNodeId,
      leaderNodeId: null,
      isLeader: false,
      canWrite: false,
      epoch: baseEpoch,
      shardEpoch: Number.isInteger(currentState?.shardEpoch) ? currentState.shardEpoch : 0,
      fencingToken: null,
      quorum: { totalVoters, quorumRequired, votes, hasQuorum: false },
      quorumWarning,
      fencedReason: 'quorum_lost',
      maxClockDriftMs,
      clockDriftWarning,
      eligibleNodeIds: [],
      reachablePeerIds,
      peerStatuses,
      reason: 'quorum_lost',
    };
  }

  // Build candidate set from reachable config-matched nodes in quorum
  const candidates = [...reachableConfigMatchedPeers];
  if (localProcessHealthy) {
    candidates.push({
      id: localNodeId,
      priority: localNodeDef.priority,
      score: localScore,
      status: localStatus,
      isHealthy: localScore >= minHealthyScore,
      syncReady: localSyncReady,
      configMatched: true,
      stableHealthySinceMs: localStableHealthySinceMs,
      stableHealthyDurationMs: localStableHealthyDurationMs,
    });
  }

  const readyHealthy = candidates.filter((c) => c.isHealthy && c.syncReady);
  const sortedReadyHealthy = [...readyHealthy].sort(compareCandidates);
  const eligibleNodeIds = [...readyHealthy]
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    .map((c) => c.id);

  const readyById = new Map(readyHealthy.map((c) => [c.id, c]));
  const claimingLeaders = [];
  for (const peerClaim of activeLeaderPeers) {
    const cand = readyById.get(peerClaim.id);
    if (cand) claimingLeaders.push({ candidate: cand, epoch: peerClaim.epoch });
  }
  if (currentState?.state === 'ACTIVE_LEADER' && currentEpoch > 0) {
    const localCand = readyById.get(localNodeId);
    if (localCand) claimingLeaders.push({ candidate: localCand, epoch: currentEpoch });
  }

  let highestClaimEpoch = 0;
  for (const c of claimingLeaders) {
    if (c.epoch > highestClaimEpoch) highestClaimEpoch = c.epoch;
  }
  const topClaimants = highestClaimEpoch > 0
    ? claimingLeaders.filter((c) => c.epoch === highestClaimEpoch)
    : [];

  // Higher-epoch leaders reported by reachable peers (even if the leader itself is partitioned from us!)
  const higherEpochExternalReports = reportedLeaderPeers.filter(
    (r) => r.leaderId !== localNodeId && r.epoch > currentEpoch
  );
  let highestExternalReportEpoch = 0;
  for (const r of higherEpochExternalReports) {
    if (r.epoch > highestExternalReportEpoch) highestExternalReportEpoch = r.epoch;
  }
  const topExternalReports = highestExternalReportEpoch > 0
    ? higherEpochExternalReports.filter((r) => r.epoch === highestExternalReportEpoch)
    : [];

  const currentLeaderId = currentState?.leaderNodeId || (topClaimants.length === 1 ? topClaimants[0].candidate.id : null);
  let chosenLeader = null;
  let adoptedExternalLeaderId = null;
  let adoptedExternalEpoch = 0;
  let reason = 'initial_election';

  // 1. Explicit manual switchover target (must be healthy, syncReady, configMatched, in quorum)
  if (manualSwitchTargetId) {
    const manualTarget = readyHealthy.find((c) => c.id === manualSwitchTargetId);
    if (manualTarget) {
      chosenLeader = manualTarget;
      reason = 'manual_switchover';
    }
  }

  // 1b. Resolve dual-leader conflicts deterministically and adopt strictly higher-epoch leaders
  //     (including higher-epoch leaders reported via an intermediary peer during asymmetric partitions!)
  if (!chosenLeader && topExternalReports.length > 0 && highestExternalReportEpoch >= highestClaimEpoch) {
    // Deterministically pick highest-priority (lowest integer) reported leader at highest epoch
    const sortedReports = [...topExternalReports].sort((a, b) => {
      const pa = nodeById.get(a.leaderId)?.priority ?? 1000;
      const pb = nodeById.get(b.leaderId)?.priority ?? 1000;
      return pa - pb || a.leaderId.localeCompare(b.leaderId);
    });
    const adoptedId = sortedReports[0].leaderId;
    const directCand = readyById.get(adoptedId);
    if (directCand) {
      chosenLeader = directCand;
    } else {
      adoptedExternalLeaderId = adoptedId;
      adoptedExternalEpoch = highestExternalReportEpoch;
    }
    reason = 'higher_epoch_leader_adopted';
  } else if (!chosenLeader && topClaimants.length > 1) {
    const orderedClaimants = topClaimants.map((c) => c.candidate).sort(compareCandidates);
    chosenLeader = orderedClaimants[0];
    reason = 'dual_leader_tie_break';
  } else if (!chosenLeader && topClaimants.length === 1 && highestClaimEpoch > currentEpoch) {
    chosenLeader = topClaimants[0].candidate;
    reason = 'higher_epoch_leader_adopted';
  }

  // 2. Normal election with anti-flapping & failback policy
  if (!chosenLeader && !adoptedExternalLeaderId && sortedReadyHealthy.length > 0) {
    const rawCurrentLeader = currentLeaderId
      ? readyHealthy.find((c) => c.id === currentLeaderId)
      : null;
    // If a reachable peer we previously thought was leader explicitly reports a DIFFERENT leader (it stepped down),
    // do not retain it as currentLeader (prevents standby-standby livelock).
    const currentLeader = rawCurrentLeader && (
      rawCurrentLeader.id === localNodeId ||
      !rawCurrentLeader.reportedLeaderId ||
      rawCurrentLeader.reportedLeaderId === rawCurrentLeader.id
    )
      ? rawCurrentLeader
      : null;
    const bestCandidate = sortedReadyHealthy[0];

    if (currentLeader) {
      if (failbackPolicy === 'manual') {
        if (manualFailbackRequested === true) {
          chosenLeader = bestCandidate;
          reason = bestCandidate.id === currentLeader.id ? 'leader_retained' : 'manual_failback';
        } else {
          chosenLeader = currentLeader;
          reason = 'leader_retained_manual_failback';
        }
      } else if (failbackPolicy === 'delayed-auto') {
        // Preempt only for a strictly higher-priority (lower integer) node that remained stable for holdDownMs.
        // Prefer clock-independent stableHealthyDurationMs over wall-clock stableHealthySinceMs.
        const higherPriorityCandidates = sortedReadyHealthy.filter(
          (c) => c.id !== currentLeader.id && c.priority < currentLeader.priority
        );
        const eligiblePreemptor = higherPriorityCandidates.find((c) => {
          if (typeof c.stableHealthyDurationMs === 'number' && Number.isFinite(c.stableHealthyDurationMs)) {
            return c.stableHealthyDurationMs >= failbackHoldDownMs;
          }
          return (
            typeof c.stableHealthySinceMs === 'number' &&
            Number.isFinite(c.stableHealthySinceMs) &&
            (nowMs - c.stableHealthySinceMs) >= failbackHoldDownMs
          );
        });
        if (eligiblePreemptor) {
          chosenLeader = eligiblePreemptor;
          reason = 'delayed_auto_failback';
        } else {
          chosenLeader = currentLeader;
          reason = higherPriorityCandidates.length > 0 ? 'failback_hold_down_active' : 'leader_retained';
        }
      } else {
        chosenLeader = currentLeader;
        reason = 'leader_retained';
      }
    } else {
      chosenLeader = bestCandidate;
      reason = currentLeaderId ? 'failover_election' : 'initial_election';
    }
  } else if (!chosenLeader && !adoptedExternalLeaderId) {
    reason = !localSyncReady ? 'awaiting_sync_ready' : 'no_healthy_ready_node';
  }

  // 2b. Asymmetric partition guard (C-02):
  // If localNodeId was selected as leader, verify it has a supporting quorum WITHOUT counting peers
  // that actively recognize a DIFFERENT leader at epoch >= currentEpoch!
  // Note: during an all-reachable same-epoch `dual_leader_tie_break`, the deterministically highest-priority
  // winner does NOT step down to lower-priority reachable peers that are simultaneously yielding to it —
  // UNLESS a dissenting peer reports a strictly higher epoch OR an unreachable (partitioned) leader!
  const effectiveLocalLeadershipVotes = (() => {
    if (reason === 'dual_leader_tie_break') {
      const partitionDissentCount = reachableConfigMatchedPeers.filter(
        (p) =>
          p.dissentsFromLocal &&
          (p.epoch > currentEpoch || !readyById.has(p.reportedLeaderId))
      ).length;
      return (localProcessHealthy ? 1 : 0) + (reachableConfigMatchedPeers.length - partitionDissentCount) + witnessCount;
    }
    return localLeadershipVotes;
  })();

  const isExplicitLocalHandoff = reason === 'manual_switchover' && chosenLeader?.id === localNodeId;
  if (
    chosenLeader &&
    chosenLeader.id === localNodeId &&
    !isExplicitLocalHandoff &&
    totalVoters >= 3 &&
    effectiveLocalLeadershipVotes < quorumRequired
  ) {
    if (dissentingPeers.length > 0) {
      let maxDissentEpoch = 0;
      for (const d of dissentingPeers) {
        if (d.epoch > maxDissentEpoch) maxDissentEpoch = d.epoch;
      }
      const topDissent = dissentingPeers
        .filter((d) => d.epoch === maxDissentEpoch)
        .sort((a, b) => {
          const pa = nodeById.get(a.leaderId)?.priority ?? 1000;
          const pb = nodeById.get(b.leaderId)?.priority ?? 1000;
          return pa - pb || a.leaderId.localeCompare(b.leaderId);
        });
      chosenLeader = null;
      adoptedExternalLeaderId = topDissent[0].leaderId;
      adoptedExternalEpoch = Math.max(baseEpoch, topDissent[0].epoch);
      reason = topDissent[0].epoch > currentEpoch
        ? 'higher_epoch_leader_adopted'
        : 'peer_leader_dissent_step_down';
    } else {
      chosenLeader = null;
      reason = 'leadership_quorum_lost';
    }
  }

  const resolvedLeaderId = chosenLeader ? chosenLeader.id : adoptedExternalLeaderId;

  // Strictly monotonic epoch (+ monotonic shardEpoch component for active-active membership changes)
  let nextEpoch = baseEpoch;
  let nextShardEpoch = Number.isInteger(currentState?.shardEpoch) && currentState.shardEpoch >= 0
    ? currentState.shardEpoch
    : 0;
  let fencingToken = null;
  if (resolvedLeaderId) {
    if (adoptedExternalLeaderId) {
      nextEpoch = Math.max(baseEpoch, adoptedExternalEpoch);
    } else if (resolvedLeaderId !== currentLeaderId || baseEpoch === 0) {
      nextEpoch = baseEpoch + 1;
    }

    if (config.mode === 'active-active') {
      const prevEligibleKey = Array.isArray(currentState?.eligibleNodeIds)
        ? currentState.eligibleNodeIds.join(',')
        : '';
      const nextEligibleKey = eligibleNodeIds.join(',');
      if (nextShardEpoch === 0 || nextEpoch > baseEpoch || nextEligibleKey !== prevEligibleKey) {
        nextShardEpoch += 1;
      }
      fencingToken = `${nextEpoch}:${resolvedLeaderId}:s${nextShardEpoch}`;
    } else {
      fencingToken = `${nextEpoch}:${resolvedLeaderId}`;
    }
  }

  // Determine local node state
  let state;
  let isLeader = false;
  let canWrite = false;
  let fencedReason = null;

  if (resolvedLeaderId && resolvedLeaderId === localNodeId) {
    state = 'ACTIVE_LEADER';
    isLeader = true;
    canWrite = true;
  } else if (!localSyncReady) {
    state = 'SYNCING';
  } else if (!resolvedLeaderId) {
    state = 'FENCED';
    fencedReason = reason === 'leadership_quorum_lost' ? 'leadership_quorum_lost' : 'no_healthy_ready_node';
  } else {
    state = 'STANDBY_READY';
  }

  // Classify cluster health mode
  let clusterHealthMode;
  if (state === 'FENCED') {
    clusterHealthMode = 'SPLIT_BRAIN_FENCED';
  } else if (state === 'SYNCING') {
    clusterHealthMode = 'SYNCING';
  } else if (readyHealthy.length >= 2) {
    clusterHealthMode = 'REDUNDANT_HEALTHY';
  } else if (hasSyncingPeer) {
    clusterHealthMode = 'SYNCING';
  } else {
    clusterHealthMode = 'DEGRADED_SIMPLEX';
  }

  return {
    state,
    clusterHealthMode,
    localNodeId,
    leaderNodeId: resolvedLeaderId || null,
    isLeader,
    canWrite,
    epoch: nextEpoch,
    shardEpoch: nextShardEpoch,
    fencingToken,
    quorum: { totalVoters, quorumRequired, votes, hasQuorum: true },
    quorumWarning,
    fencedReason,
    maxClockDriftMs,
    clockDriftWarning,
    eligibleNodeIds,
    reachablePeerIds,
    peerStatuses,
    reason,
  };
}
