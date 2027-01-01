// PostgreSQL 16 High-Availability Redundancy repository for mod_redundancy:
//   cluster_nodes, cluster_leases.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.
// Split-brain safe atomic fencing-token lease acquisition & renewal.

import { generateUuidV7 } from '../../domain/security.mjs';

const VALID_NODE_ROLES = Object.freeze(new Set(['PRIMARY', 'STANDBY', 'WITNESS']));
const VALID_NODE_STATES = Object.freeze(new Set(['ONLINE', 'DEGRADED', 'OFFLINE']));
const DEFAULT_LEASE_TTL_MS = 15000;

function mapClusterNodeRow(row) {
  if (!row) return null;
  return {
    nodeId: String(row.node_id),
    projectId: String(row.project_id),
    hostname: String(row.hostname),
    role: String(row.role),
    state: String(row.state),
    lastHeartbeatMs: Number(row.last_heartbeat_ms),
    appVersion: String(row.app_version),
  };
}

function mapClusterLeaseRow(row) {
  if (!row) return null;
  return {
    leaseName: String(row.lease_name),
    projectId: String(row.project_id),
    holderNodeId: String(row.holder_node_id),
    fencingToken: Number(row.fencing_token),
    leaseExpiresMs: Number(row.lease_expires_ms),
  };
}

/**
 * Create High-Availability Redundancy PostgreSQL repository (`mod_redundancy`).
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createRedundancyRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createRedundancyRepo requires a pgPool adapter with query().');
  }

  /**
   * Register a cluster node or refresh its heartbeat, role, state, and appVersion.
   */
  async function registerOrHeartbeatNode(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('registerOrHeartbeatNode requires a payload object.');
    }

    const nodeId = String(input.nodeId ?? input.node_id ?? generateUuidV7()).trim();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const hostname = String(input.hostname ?? '').trim();
    const role = String(input.role ?? '').trim().toUpperCase();
    const state = String(input.state ?? 'ONLINE').trim().toUpperCase();
    const appVersion = String(input.appVersion ?? input.app_version ?? '').trim();
    const nowMs = Math.trunc(Number(input.nowMs ?? input.now_ms ?? Date.now()));

    if (!nodeId) throw new Error('registerOrHeartbeatNode requires nodeId.');
    if (!projectId) throw new Error('registerOrHeartbeatNode requires projectId.');
    if (!hostname) throw new Error('registerOrHeartbeatNode requires hostname.');
    if (!VALID_NODE_ROLES.has(role)) {
      throw new RangeError(
        `registerOrHeartbeatNode role must be one of: PRIMARY, STANDBY, WITNESS. Received "${role}".`,
      );
    }
    if (!VALID_NODE_STATES.has(state)) {
      throw new RangeError(
        `registerOrHeartbeatNode state must be one of: ONLINE, DEGRADED, OFFLINE. Received "${state}".`,
      );
    }
    if (!appVersion) throw new Error('registerOrHeartbeatNode requires appVersion.');
    if (!Number.isFinite(nowMs)) {
      throw new RangeError('registerOrHeartbeatNode nowMs must be a finite integer.');
    }

    const res = await db.query(
      `
      INSERT INTO cluster_nodes (
        node_id, project_id, hostname, role, state, last_heartbeat_ms, app_version
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (node_id) DO UPDATE SET
        hostname = EXCLUDED.hostname,
        role = EXCLUDED.role,
        state = EXCLUDED.state,
        last_heartbeat_ms = EXCLUDED.last_heartbeat_ms,
        app_version = EXCLUDED.app_version
      RETURNING node_id, project_id, hostname, role, state, last_heartbeat_ms, app_version
      `,
      [nodeId, projectId, hostname, role, state, nowMs, appVersion],
    );

    return mapClusterNodeRow(res.rows[0]);
  }

  /**
   * List all cluster nodes registered for a project.
   */
  async function listNodes(projectId) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const res = await db.query(
      `
      SELECT node_id, project_id, hostname, role, state, last_heartbeat_ms, app_version
      FROM cluster_nodes
      WHERE project_id = $1
      ORDER BY role ASC, hostname ASC, node_id ASC
      `,
      [pid],
    );

    return res.rows.map(mapClusterNodeRow);
  }

  /**
   * Fetch a distributed cluster lease by leaseName.
   */
  async function getLease(leaseName) {
    const name = String(leaseName ?? '').trim();
    if (!name) return null;

    const res = await db.query(
      `
      SELECT lease_name, project_id, holder_node_id, fencing_token, lease_expires_ms
      FROM cluster_leases
      WHERE lease_name = $1
      `,
      [name],
    );

    return mapClusterLeaseRow(res.rows[0]);
  }

  /**
   * Atomically acquire or renew a distributed cluster lease with monotonic fencing_token.
   *
   * - If the lease does not exist: inserts with `fencing_token = 1`.
   * - If held by the same `holderNodeId`: renews `lease_expires_ms`, preserves `fencing_token`.
   * - If held by another node AND expired (`lease_expires_ms <= nowMs`): transfers ownership
   *   and atomically increments `fencing_token = fencing_token + 1`.
   * - If actively held by another node (`lease_expires_ms > nowMs`): does NOT update and
   *   returns `{ acquired: false, lease: currentLease, fencingToken: currentLease?.fencingToken ?? null }`.
   */
  async function acquireOrRenewLease({
    projectId,
    leaseName,
    holderNodeId,
    ttlMs = DEFAULT_LEASE_TTL_MS,
    nowMs = undefined,
    useServerClock = undefined,
  } = {}) {
    const pid = String(projectId ?? '').trim();
    const name = String(leaseName ?? '').trim();
    const holder = String(holderNodeId ?? '').trim();
    const ttl = Math.trunc(Number(ttlMs));

    if (!pid) throw new Error('acquireOrRenewLease requires projectId.');
    if (!name) throw new Error('acquireOrRenewLease requires leaseName.');
    if (!holder) throw new Error('acquireOrRenewLease requires holderNodeId.');
    if (!Number.isFinite(ttl) || ttl <= 0) {
      throw new RangeError('acquireOrRenewLease ttlMs must be a positive finite integer.');
    }

    const shouldUseServerClock = useServerClock === true || (useServerClock !== false && nowMs === undefined);
    let res;

    if (shouldUseServerClock) {
      res = await db.query(
        `
        INSERT INTO cluster_leases (
          lease_name, project_id, holder_node_id, fencing_token, lease_expires_ms
        ) VALUES (
          $1,
          $2,
          $3,
          1,
          (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint + $4::bigint
        )
        ON CONFLICT (lease_name) DO UPDATE SET
          holder_node_id = EXCLUDED.holder_node_id,
          fencing_token = CASE
            WHEN cluster_leases.holder_node_id = EXCLUDED.holder_node_id THEN cluster_leases.fencing_token
            ELSE cluster_leases.fencing_token + 1
          END,
          lease_expires_ms = (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint + $4::bigint
        WHERE cluster_leases.holder_node_id = EXCLUDED.holder_node_id
           OR cluster_leases.lease_expires_ms <= (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint
        RETURNING lease_name, project_id, holder_node_id, fencing_token, lease_expires_ms
        `,
        [name, pid, holder, ttl],
      );
    } else {
      const ts = Math.trunc(Number(nowMs));
      if (!Number.isFinite(ts)) {
        throw new RangeError('acquireOrRenewLease nowMs must be a finite integer.');
      }
      const leaseExpiresMs = ts + ttl;
      res = await db.query(
        `
        INSERT INTO cluster_leases (
          lease_name, project_id, holder_node_id, fencing_token, lease_expires_ms
        ) VALUES ($1, $2, $3, 1, $4)
        ON CONFLICT (lease_name) DO UPDATE SET
          holder_node_id = EXCLUDED.holder_node_id,
          fencing_token = CASE
            WHEN cluster_leases.holder_node_id = EXCLUDED.holder_node_id THEN cluster_leases.fencing_token
            ELSE cluster_leases.fencing_token + 1
          END,
          lease_expires_ms = EXCLUDED.lease_expires_ms
        WHERE cluster_leases.holder_node_id = EXCLUDED.holder_node_id
           OR cluster_leases.lease_expires_ms <= $5
        RETURNING lease_name, project_id, holder_node_id, fencing_token, lease_expires_ms
        `,
        [name, pid, holder, leaseExpiresMs, ts],
      );
    }

    if (res.rows[0]) {
      const lease = mapClusterLeaseRow(res.rows[0]);
      return {
        acquired: true,
        lease,
        fencingToken: lease.fencingToken,
      };
    }

    const currentLease = await getLease(name);
    return {
      acquired: false,
      lease: currentLease,
      fencingToken: currentLease ? currentLease.fencingToken : null,
    };
  }

  /**
   * Atomically release (expire) a distributed cluster lease held by `holderNodeId`.
   *
   * Distributed-systems & IEC 62443 invariants:
   * - Ownership guard (`lease_name = $1 AND project_id = $2 AND holder_node_id = $3`):
   *   a non-holder node can NEVER steal or revoke another node's active lease.
   * - Monotonic fencing-token preservation: expires `lease_expires_ms = 0` rather than
   *   deleting the row so `fencing_token` never resets back to 1 on subsequent acquisition.
   * - Safe idempotency: `AND lease_expires_ms > 0` reports `released: false` if already expired.
   *
   * @param {{ projectId?: string, leaseName?: string, holderNodeId?: string }} [input]
   * @returns {Promise<{ released: boolean, leaseName: string, holderNodeId: string }>}
   */
  async function releaseLease({
    projectId,
    leaseName,
    holderNodeId,
  } = {}) {
    const pid = String(projectId ?? '').trim();
    const name = String(leaseName ?? '').trim();
    const holder = String(holderNodeId ?? '').trim();

    if (!pid) throw new Error('releaseLease requires projectId.');
    if (!name) throw new Error('releaseLease requires leaseName.');
    if (!holder) throw new Error('releaseLease requires holderNodeId.');

    const res = await db.query(
      `
      UPDATE cluster_leases
      SET lease_expires_ms = 0
      WHERE lease_name = $1
        AND project_id = $2
        AND holder_node_id = $3
        AND lease_expires_ms > 0
      RETURNING lease_name, project_id, holder_node_id, fencing_token, lease_expires_ms
      `,
      [name, pid, holder],
    );

    return {
      released: Boolean(res.rows && res.rows.length > 0),
      leaseName: name,
      holderNodeId: holder,
    };
  }

  return {
    registerOrHeartbeatNode,
    listNodes,
    acquireOrRenewLease,
    releaseLease,
    getLease,
  };
}
