// Pure Domain N-Node Deterministic Device Sharding & Ownership Resolution
// ZERO I/O, ZERO external dependencies.

import { sha256Hex } from './security.mjs';

function buildCanonicalEligiblePool(config, electionState) {
  const nodes = Array.isArray(config?.nodes) ? config.nodes : [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const rawEligible = Array.isArray(electionState?.eligibleNodeIds)
    ? electionState.eligibleNodeIds
    : [];

  const unique = [];
  const seen = new Set();
  for (const id of rawEligible) {
    if (!seen.has(id) && nodeMap.has(id)) {
      seen.add(id);
      unique.push(nodeMap.get(id));
    }
  }
  unique.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  return unique.map((n) => n.id);
}

export function resolveDeviceOwnership({ config, electionState, localNodeId, deviceId }) {
  const id = String(deviceId);

  if (!config?.enabled || config.mode === 'standalone') {
    return {
      deviceId: id,
      ownerNodeId: localNodeId,
      isLocalOwner: true,
      canPoll: true,
      canWrite: true,
      pollingMode: 'active',
      fencingToken: electionState?.fencingToken ?? null,
    };
  }

  if (!electionState || electionState.state === 'FENCED' || !electionState.leaderNodeId) {
    return {
      deviceId: id,
      ownerNodeId: null,
      isLocalOwner: false,
      canPoll: false,
      canWrite: false,
      pollingMode: 'fenced',
      fencingToken: null,
    };
  }

  if (config.mode === 'hot-standby' || config.mode === 'warm-standby') {
    const ownerNodeId = electionState.leaderNodeId;
    const isLocalOwner = ownerNodeId === localNodeId;
    const standbyPassive =
      config.mode === 'hot-standby' &&
      config.pollingPolicy === 'standby-passive' &&
      electionState.state === 'STANDBY_READY';

    return {
      deviceId: id,
      ownerNodeId,
      isLocalOwner,
      canPoll: isLocalOwner || standbyPassive,
      canWrite: isLocalOwner,
      pollingMode: isLocalOwner ? 'active' : (standbyPassive ? 'standby-passive' : 'idle'),
      fencingToken: electionState.fencingToken ?? null,
    };
  }

  // Active-Active deterministic sharding across arbitrary N eligible nodes
  const eligiblePool = buildCanonicalEligiblePool(config, electionState);
  if (eligiblePool.length === 0) {
    return {
      deviceId: id,
      ownerNodeId: null,
      isLocalOwner: false,
      canPoll: false,
      canWrite: false,
      pollingMode: 'fenced',
      fencingToken: null,
    };
  }

  const eligibleSet = new Set(eligiblePool);
  const assignment = config.sharding?.deviceAssignments?.[id] || null;
  let ownerNodeId = null;

  if (assignment?.preferredNodeId && eligibleSet.has(assignment.preferredNodeId)) {
    ownerNodeId = assignment.preferredNodeId;
  } else if (Array.isArray(assignment?.failoverOrder)) {
    for (const candidateId of assignment.failoverOrder) {
      if (eligibleSet.has(candidateId)) {
        ownerNodeId = candidateId;
        break;
      }
    }
  }

  if (!ownerNodeId) {
    const hashPrefix = parseInt(sha256Hex(id).slice(0, 8), 16);
    ownerNodeId = eligiblePool[hashPrefix % eligiblePool.length];
  }

  const isLocalOwner = ownerNodeId === localNodeId;
  const localIsEligible = eligibleSet.has(localNodeId);
  const passivePoll = !isLocalOwner && localIsEligible && config.pollingPolicy === 'standby-passive';

  return {
    deviceId: id,
    ownerNodeId,
    isLocalOwner,
    canPoll: isLocalOwner || passivePoll,
    canWrite: isLocalOwner,
    pollingMode: isLocalOwner ? 'active' : (passivePoll ? 'standby-passive' : 'idle'),
    fencingToken: electionState.fencingToken ?? null,
  };
}

export function resolveAllDeviceOwnership({ config, electionState, localNodeId, deviceIds = [] }) {
  const assignments = [];
  const byDeviceId = {};
  const ownedDeviceIds = [];
  const pollableDeviceIds = [];

  for (const deviceId of deviceIds) {
    const resolved = resolveDeviceOwnership({
      config,
      electionState,
      localNodeId,
      deviceId,
    });
    assignments.push(resolved);
    byDeviceId[resolved.deviceId] = resolved;
    if (resolved.isLocalOwner) ownedDeviceIds.push(resolved.deviceId);
    if (resolved.canPoll) pollableDeviceIds.push(resolved.deviceId);
  }

  return {
    assignments,
    byDeviceId,
    ownedDeviceIds,
    pollableDeviceIds,
  };
}
