// LAN Sync Module — Domain Contracts & Constants (PURE, ZERO I/O)

export const LAN_SYNC_PROTOCOL_VERSION = 1;

export const SYNC_SCOPES = Object.freeze([
  'catalog',
  'protocols',
  'projects',
  'designs',
  'components',
  'features',
]);

export const DEFAULT_ENABLED_SCOPES = Object.freeze({
  catalog: true,
  protocols: true,
  projects: true,
  designs: true,
  components: true,
  features: true,
});

export const OP_TYPES = Object.freeze({
  UPSERT: 'upsert',
  DELETE: 'delete',
});

export const SYNC_LIMITS = Object.freeze({
  DEFAULT_SYNC_PORT: 4780,
  DEFAULT_DISCOVERY_PORT: 4781,
  MIN_PORT: 1024,
  MAX_PORT: 65535,
  MIN_SECRET_LENGTH: 8,
  MAX_SECRET_LENGTH: 256,
  MAX_PEER_NAME_LENGTH: 80,
  MAX_PEERS: 64,
  MAX_BATCH_OPS: 100,
  MAX_REQUEST_BYTES: 32 * 1024 * 1024, // 32 MB gzipped batch ceiling
  MAX_PROTOCOL_FILE_BYTES: 16 * 1024 * 1024,
  MAX_ASSET_FILE_BYTES: 24 * 1024 * 1024,
  CLOCK_SKEW_MS: 60_000,
  NONCE_TTL_MS: 120_000,
  MAX_NONCE_CACHE: 4096,
  LOCAL_SCAN_INTERVAL_MS: 2000,
  PEER_PULL_INTERVAL_MS: 6000,
  DISCOVERY_INTERVAL_MS: 8000,
  HTTP_TIMEOUT_MS: 12_000,
});

export const SYNC_HEADERS = Object.freeze({
  NODE_ID: 'x-ngx-sync-node',
  NODE_NAME: 'x-ngx-sync-name',
  TIMESTAMP: 'x-ngx-sync-ts',
  NONCE: 'x-ngx-sync-nonce',
  SIGNATURE: 'x-ngx-sync-sig',
  VERSION: 'x-ngx-sync-version',
});

export const SAFE_PROTOCOL_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.(ngxdriver|json)$/;
export const SAFE_ASSET_RELPATH_RE = /^(2d|3d|thumb)\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/;
export const SAFE_NODE_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function sanitizePlainObject(value, depth = 0) {
  if (depth > 20) return null;
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePlainObject(item, depth + 1));
  }
  const clean = Object.create(null);
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    clean[key] = sanitizePlainObject(val, depth + 1);
  }
  return Object.assign({}, clean);
}

export function isValidScope(scope) {
  return typeof scope === 'string' && SYNC_SCOPES.includes(scope);
}

export function isValidOpType(opType) {
  return opType === OP_TYPES.UPSERT || opType === OP_TYPES.DELETE;
}

export function validateSyncOp(op) {
  if (!op || typeof op !== 'object') return { ok: false, reason: 'Invalid op object' };
  if (typeof op.opId !== 'string' || op.opId.length < 8 || op.opId.length > 120) {
    return { ok: false, reason: 'Invalid opId' };
  }
  if (typeof op.originNodeId !== 'string' || !SAFE_NODE_ID_RE.test(op.originNodeId)) {
    return { ok: false, reason: 'Invalid originNodeId' };
  }
  if (!isValidScope(op.scope)) {
    return { ok: false, reason: `Unsupported scope: ${String(op.scope)}` };
  }
  if (typeof op.entityKey !== 'string' || op.entityKey.length < 1 || op.entityKey.length > 400) {
    return { ok: false, reason: 'Invalid entityKey' };
  }
  if (!isValidOpType(op.opType)) {
    return { ok: false, reason: `Invalid opType: ${String(op.opType)}` };
  }
  if (typeof op.hlcTs !== 'string' || op.hlcTs.length < 10 || op.hlcTs.length > 80) {
    return { ok: false, reason: 'Invalid hlcTs' };
  }
  if (typeof op.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(op.contentHash)) {
    return { ok: false, reason: 'Invalid contentHash' };
  }
  if (op.opType === OP_TYPES.UPSERT && typeof op.payloadGzB64 !== 'string') {
    return { ok: false, reason: 'Missing payloadGzB64 for upsert op' };
  }
  return { ok: true };
}
