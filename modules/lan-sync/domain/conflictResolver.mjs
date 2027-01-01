// LAN Sync Module — Deterministic Hybrid Logical Clock & LWW Conflict Resolver (PURE, ZERO I/O)
// Supports multi-peer (2..N) Add / Edit / Delete convergence with tombstones and loop prevention.

import { OP_TYPES } from './contracts.mjs';

/**
 * Format a sortable Hybrid Logical Clock timestamp:
 * `<UTC-ISO-24-chars>#<6-digit-zero-padded-counter>#<originNodeId>`
 * Lexicographic comparison yields total deterministic ordering across N peers.
 */
export function createHlcGenerator(nodeId) {
  let lastWallMs = 0;
  let counter = 0;

  return {
    now() {
      const nowMs = Date.now();
      if (nowMs > lastWallMs) {
        lastWallMs = nowMs;
        counter = 0;
      } else {
        counter += 1;
      }
      return formatHlc(lastWallMs, counter, nodeId);
    },

    observe(remoteHlcTs) {
      const parsed = parseHlc(remoteHlcTs);
      const nowMs = Date.now();
      const maxMs = Math.max(nowMs, lastWallMs, parsed.wallMs);
      if (maxMs === lastWallMs && maxMs === parsed.wallMs) {
        counter = Math.max(counter, parsed.counter) + 1;
      } else if (maxMs === lastWallMs) {
        counter += 1;
      } else if (maxMs === parsed.wallMs) {
        lastWallMs = maxMs;
        counter = parsed.counter + 1;
      } else {
        lastWallMs = maxMs;
        counter = 0;
      }
      return formatHlc(lastWallMs, counter, nodeId);
    },
  };
}

export function formatHlc(wallMs, counter, nodeId) {
  const iso = new Date(Number(wallMs) || 0).toISOString();
  const c = String(Math.max(0, Number(counter) || 0)).padStart(6, '0');
  return `${iso}#${c}#${String(nodeId || '')}`;
}

export function parseHlc(hlcTs) {
  const raw = String(hlcTs || '');
  const parts = raw.split('#');
  const wallMs = Date.parse(parts[0] || '') || 0;
  const counter = Number.parseInt(parts[1] || '0', 10) || 0;
  const nodeId = parts[2] || '';
  return { wallMs, counter, nodeId };
}

/**
 * Compare two HLC strings deterministically.
 * Returns >0 if a is newer than b, <0 if b is newer, 0 if identical.
 */
export function compareHlc(a, b) {
  if (a === b) return 0;
  const pa = parseHlc(a);
  const pb = parseHlc(b);
  if (pa.wallMs !== pb.wallMs) return pa.wallMs > pb.wallMs ? 1 : -1;
  if (pa.counter !== pb.counter) return pa.counter > pb.counter ? 1 : -1;
  if (pa.nodeId !== pb.nodeId) return pa.nodeId > pb.nodeId ? 1 : -1;
  return 0;
}

/**
 * Determine whether an incoming remote operation should be applied to local state.
 * Handles:
 *  - Duplicate op_id suppression
 *  - Identical content hash idempotency
 *  - Last-Write-Wins (LWW) across upserts and delete tombstones
 *  - Tie-breaker: DELETE wins over UPSERT only if HLC is strictly newer (or identical wall+counter with higher nodeId)
 *
 * @param {{
 *   contentHash?: string | null,
 *   lastHlcTs?: string | null,
 *   isDeleted?: boolean,
 * } | null} localEntityState
 * @param {{
 *   opId: string,
 *   opType: 'upsert' | 'delete',
 *   hlcTs: string,
 *   contentHash: string,
 * }} remoteOp
 * @param {boolean} alreadySeenOpId
 * @returns {{ apply: boolean, reason: string }}
 */
export function decideRemoteOp(localEntityState, remoteOp, alreadySeenOpId = false) {
  if (alreadySeenOpId) {
    return { apply: false, reason: 'duplicate_op_id' };
  }
  if (!localEntityState || !localEntityState.lastHlcTs) {
    return { apply: true, reason: 'new_entity' };
  }

  const cmp = compareHlc(remoteOp.hlcTs, localEntityState.lastHlcTs);
  if (cmp < 0) {
    return { apply: false, reason: 'stale_hlc' };
  }

  if (cmp === 0) {
    // Same HLC: identical op already reflected
    if (
      remoteOp.opType === OP_TYPES.DELETE &&
      localEntityState.isDeleted
    ) {
      return { apply: false, reason: 'already_deleted' };
    }
    if (
      remoteOp.opType === OP_TYPES.UPSERT &&
      !localEntityState.isDeleted &&
      localEntityState.contentHash === remoteOp.contentHash
    ) {
      return { apply: false, reason: 'identical_hash' };
    }
    return { apply: false, reason: 'equal_hlc_ignored' };
  }

  // Remote HLC is strictly newer than local HLC
  if (remoteOp.opType === OP_TYPES.DELETE) {
    if (localEntityState.isDeleted) {
      return { apply: false, reason: 'already_deleted_newer_ts' };
    }
    return { apply: true, reason: 'remote_delete_wins' };
  }

  if (!localEntityState.isDeleted && localEntityState.contentHash === remoteOp.contentHash) {
    // Content is identical; metadata HLC can still advance without rewriting SQLite
    return { apply: false, reason: 'same_content_advance_clock' };
  }

  return { apply: true, reason: 'remote_upsert_wins' };
}
