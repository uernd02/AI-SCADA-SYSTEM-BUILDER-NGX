// Hexagonal Architecture Port Contracts & Safe No-Op / In-Memory Defaults
// ZERO I/O, ZERO external dependencies.

export const PORT_CONTRACTS = Object.freeze({
  PeerTransportPort: Object.freeze([
    'sendHeartbeat',
    'fetchSnapshot',
    'pushReplicationBatch',
    'requestSwitchover',
  ]),
  WitnessPort: Object.freeze([
    'acquireOrRenewLease',
    'checkStatus',
  ]),
  SpoolStoragePort: Object.freeze([
    'enqueue',
    'peekBatch',
    'ackBatch',
    'stats',
    'close',
  ]),
  StateReplicationPort: Object.freeze([
    'captureSnapshot',
    'applySnapshot',
    'getDeltaSince',
    'applyDeltaBatch',
  ]),
  DeviceOwnershipHookPort: Object.freeze([
    'onOwnershipChanged',
    'getDeviceIds',
  ]),
  ClockPort: Object.freeze([
    'nowMs',
  ]),
  AuditPort: Object.freeze([
    'record',
  ]),
});

export const OPTIONAL_PORT_CONTRACTS = Object.freeze({
  CloudSyncPort: Object.freeze([
    'pushBatch',
    'flushNow',
    'getStatus',
    'start',
    'stop',
    'close',
  ]),
});

export function assertPortContract(portName, impl) {
  const requiredMethods = PORT_CONTRACTS[portName];
  if (!requiredMethods) {
    throw new TypeError(`Unknown port contract "${portName}"`);
  }
  if (!impl || typeof impl !== 'object') {
    throw new TypeError(`Port "${portName}" implementation must be a non-null object`);
  }
  const missing = requiredMethods.filter((method) => typeof impl[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(
      `Port "${portName}" implementation is missing required methods: ${missing.join(', ')}`
    );
  }
  return impl;
}

export function assertOptionalPortContract(portName, impl) {
  const requiredMethods = OPTIONAL_PORT_CONTRACTS[portName];
  if (!requiredMethods) {
    throw new TypeError(`Unknown optional port contract "${portName}"`);
  }
  if (!impl || typeof impl !== 'object') {
    throw new TypeError(`Optional port "${portName}" implementation must be a non-null object`);
  }
  const missing = requiredMethods.filter((method) => typeof impl[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(
      `Optional port "${portName}" implementation is missing required methods: ${missing.join(', ')}`
    );
  }
  return impl;
}

function createInMemoryNoopSpool() {
  const items = new Map();
  let totalBytes = 0;
  return {
    async enqueue(item) {
      if (!item || !item.idempotencyKey || items.has(item.idempotencyKey)) {
        return { accepted: false, duplicate: Boolean(item?.idempotencyKey && items.has(item.idempotencyKey)), evicted: 0 };
      }
      const byteSize = Number.isFinite(item.byteSize) && item.byteSize > 0 ? Math.trunc(item.byteSize) : 64;
      items.set(item.idempotencyKey, { ...item, byteSize });
      totalBytes += byteSize;
      return { accepted: true, duplicate: false, evicted: 0 };
    },
    async peekBatch(maxCount = 200) {
      return [...items.values()].slice(0, maxCount);
    },
    async ackBatch(keys = []) {
      let removed = 0;
      for (const key of keys) {
        const existing = items.get(key);
        if (existing) {
          items.delete(key);
          totalBytes = Math.max(0, totalBytes - existing.byteSize);
          removed += 1;
        }
      }
      return removed;
    },
    async stats() {
      let liveCount = 0;
      let backfillCount = 0;
      let alarmCount = 0;
      let oldestTimestampMs = null;
      for (const item of items.values()) {
        if (item.lane === 'backfill') backfillCount += 1;
        else liveCount += 1;
        if (item.kind === 'alarm') alarmCount += 1;
        if (Number.isFinite(item.sourceTimestampMs)) {
          if (oldestTimestampMs === null || item.sourceTimestampMs < oldestTimestampMs) {
            oldestTimestampMs = item.sourceTimestampMs;
          }
        }
      }
      return {
        totalItems: items.size,
        totalBytes,
        liveCount,
        backfillCount,
        alarmCount,
        droppedTelemetryCount: 0,
        droppedCriticalCount: 0,
        oldestTimestampMs,
      };
    },
    async close() {},
  };
}

export function createNoopPorts(overrides = {}) {
  const auditEntries = [];
  let lastSnapshot = { version: 0, data: {} };

  const defaults = {
    peerTransport: {
      async sendHeartbeat() {
        return { ok: false, reachable: false, reason: 'noop_transport' };
      },
      async fetchSnapshot() {
        return { ok: false, snapshot: null, reason: 'noop_transport' };
      },
      async pushReplicationBatch() {
        return { ok: false, acked: 0, reason: 'noop_transport' };
      },
      async requestSwitchover() {
        return { ok: false, reason: 'noop_transport' };
      },
    },
    witness: {
      async acquireOrRenewLease() {
        return { ok: false, granted: false, reason: 'noop_witness' };
      },
      async releaseLease() {
        return { ok: true, released: false, reason: 'noop_witness' };
      },
      async checkStatus() {
        return { ok: false, reachable: false, holderNodeId: null };
      },
    },
    spoolStorage: createInMemoryNoopSpool(),
    stateReplication: {
      async captureSnapshot() {
        return lastSnapshot;
      },
      async applySnapshot(snapshot) {
        if (snapshot && typeof snapshot === 'object') {
          lastSnapshot = snapshot;
        }
        return { ok: true };
      },
      async getDeltaSince() {
        return { items: [], nextCursor: 0 };
      },
      async applyDeltaBatch() {
        return { ok: true, applied: 0 };
      },
    },
    deviceOwnershipHook: {
      async onOwnershipChanged() {},
      async getDeviceIds() {
        return [];
      },
    },
    clock: {
      nowMs() {
        return Date.now();
      },
    },
    audit: {
      async record(entry) {
        auditEntries.push({ ...entry, recordedAtMs: Date.now() });
        return { ok: true };
      },
      getEntries() {
        return [...auditEntries];
      },
    },
  };

  const merged = {
    peerTransport: assertPortContract('PeerTransportPort', overrides.peerTransport ?? defaults.peerTransport),
    witness: assertPortContract('WitnessPort', overrides.witness ?? defaults.witness),
    spoolStorage: assertPortContract('SpoolStoragePort', overrides.spoolStorage ?? defaults.spoolStorage),
    stateReplication: assertPortContract('StateReplicationPort', overrides.stateReplication ?? defaults.stateReplication),
    deviceOwnershipHook: assertPortContract('DeviceOwnershipHookPort', overrides.deviceOwnershipHook ?? defaults.deviceOwnershipHook),
    clock: assertPortContract('ClockPort', overrides.clock ?? defaults.clock),
    audit: assertPortContract('AuditPort', overrides.audit ?? defaults.audit),
  };

  return merged;
}
