// Edge-to-Cloud Asynchronous Store-and-Forward Sync Adapter (Infrastructure Layer).
// Implements OPTIONAL_PORT_CONTRACTS.CloudSyncPort using Node.js built-ins ONLY
// (plus lazy dynamic import of runtime-pg's pgPool ONLY when provider === 'postgres').
//
// ISA-95 / IEC 62443 Edge-First Resilience Invariants:
//   1. ZERO Cloud Dependency for Plant Operations: Local Plant PC ALWAYS writes to local
//      node:sqlite (or On-Prem PG) first. Cloud sync runs strictly asynchronously in the
//      background and NEVER blocks PLC polling, alarm evaluation, or HMI controls.
//   2. Durable Store-and-Forward Buffering: Uses a dedicated crash-safe NDJSON disk spool
//      under `<dataDir>/redundancy-cloud-spool` so WAN/VPS/AWS/Azure outages buffer deltas
//      durably on disk and drain chronologically with deterministic idempotency keys once
//      cloud connectivity returns.
//   3. Zero Secrets in Config or Status (IEC 62443-4-2): Bearer tokens and PostgreSQL
//      connection URLs are resolved strictly from runtime environment variables (`getEnv()`),
//      NEVER from project config, and NEVER emitted in `getStatus()`, errors, or audit logs.
//   4. Fail-Closed Network Hardening: Enforces HTTPS for non-loopback HTTP API targets
//      (unless explicitly opted in via `allowInsecureHttp: true`), blocks SSRF metadata/
//      link-local/unspecified IPs both pre-DNS and post-DNS with IP pinning, rejects HTTP
//      3xx redirects fail-closed, and bounds both timeout (5000ms) and response size (256KB).

import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';

import { isBlockedSsrfHostname } from '../domain/security.mjs';
import { createFileSpoolAdapter } from './fileSpoolAdapter.mjs';

const HTTP_TIMEOUT_MS = 5000;
const HTTP_MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_FLUSH_INTERVAL_MS = 5000;
const DEFAULT_BATCH_SIZE = 200;
const MAX_BATCHES_PER_FLUSH = 10;
const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 60000;
const MAX_TRACKED_ACKED_KEYS = 10000;
const MAX_ERROR_MESSAGE_LENGTH = 300;
const SYNC_SCHEMA_VERSION = 'ngx.scada.edge_cloud_sync.v1';

const CLOUD_SYNC_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS ngx_edge_cloud_sync_batches (
  project_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_ts_ms BIGINT NOT NULL,
  payload_json JSONB NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, idempotency_key)
)
`;

const CLOUD_SYNC_INSERT_SQL = `
INSERT INTO ngx_edge_cloud_sync_batches (
  project_id,
  idempotency_key,
  node_id,
  kind,
  source_ts_ms,
  payload_json
) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
ON CONFLICT (project_id, idempotency_key) DO NOTHING
`;

function emptySpoolStats() {
  return {
    totalItems: 0,
    totalBytes: 0,
    liveCount: 0,
    backfillCount: 0,
    alarmCount: 0,
    droppedTelemetryCount: 0,
    droppedCriticalCount: 0,
    oldestTimestampMs: null,
  };
}

function isLoopbackHostname(rawHostname) {
  let host = String(rawHostname || '').trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  return (
    host === 'localhost' ||
    host === '::1' ||
    host === '::ffff:127.0.0.1' ||
    host === '::ffff:7f00:1' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

/**
 * Post-DNS SSRF protection & IP pinning lookup callback for node:http / node:https.
 * Rejects any IP (literal or DNS-resolved) in link-local, unspecified, or cloud metadata
 * ranges (e.g. 169.254.169.254, 0.0.0.0, fe80::/10, ::ffff:169.254.169.254) BEFORE socket connect.
 */
function createSsrfPinnedLookup() {
  return (hostname, options, cb) => {
    const callback = typeof options === 'function' ? options : cb;
    const opts = typeof options === 'object' && options ? options : {};
    const cleanHost = String(hostname || '').replace(/^\[|\]$/g, '');

    if (net.isIP(cleanHost)) {
      if (isBlockedSsrfHostname(cleanHost)) {
        callback(
          Object.assign(new Error(`Post-DNS SSRF blocked IP "${cleanHost}"`), {
            code: 'SSRF_BLOCKED',
          })
        );
        return;
      }
      const family = net.isIP(cleanHost);
      if (opts.all) {
        callback(null, [{ address: cleanHost, family }]);
      } else {
        callback(null, cleanHost, family);
      }
      return;
    }

    dns.lookup(cleanHost, { all: true }, (err, addresses) => {
      if (err) {
        callback(err);
        return;
      }
      if (!Array.isArray(addresses) || addresses.length === 0) {
        callback(new Error(`Unable to resolve cloud sync host "${cleanHost}"`));
        return;
      }
      for (const rec of addresses) {
        if (isBlockedSsrfHostname(rec.address)) {
          callback(
            Object.assign(
              new Error(`Post-DNS SSRF blocked resolved IP "${rec.address}"`),
              { code: 'SSRF_BLOCKED' }
            )
          );
          return;
        }
      }
      if (opts.all) {
        callback(null, addresses);
      } else {
        callback(null, addresses[0].address, addresses[0].family);
      }
    });
  };
}

/**
 * Redact Bearer tokens, PostgreSQL URLs, embedded HTTP credentials, and explicit runtime
 * secret values so `getStatus().lastError` and audit records NEVER leak secrets (IEC 62443).
 */
function sanitizeErrorMessage(errOrMsg, runtimeSecrets = []) {
  const raw =
    errOrMsg && typeof errOrMsg === 'object' && typeof errOrMsg.message === 'string'
      ? errOrMsg.message
      : String(errOrMsg ?? 'cloud_sync_error');

  let text = raw
    .replace(/\b(postgres(?:ql)?:\/\/)[^\s'"`]+/gi, '$1[REDACTED]')
    .replace(/\b(https?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, '$1[REDACTED]@')
    .replace(/\b(Bearer\s+)[^\s'",;]+/gi, '$1[REDACTED]')
    .replace(/\b(password\s*[:=]\s*)[^\s'",;]+/gi, '$1[REDACTED]')
    .replace(/\b(token\s*[:=]\s*)[^\s'",;]+/gi, '$1[REDACTED]');

  const expandedSecrets = new Set();
  for (const s of runtimeSecrets) {
    if (typeof s !== 'string') continue;
    const trimmed = s.trim();
    if (trimmed.length < 3) continue;
    expandedSecrets.add(trimmed);
    try {
      const encoded = encodeURIComponent(trimmed);
      if (encoded && encoded !== trimmed) expandedSecrets.add(encoded);
    } catch {
      // Ignore unencodable strings
    }
    // Also extract password component if the secret looks like a URL
    try {
      const u = new URL(trimmed);
      if (u.password) {
        expandedSecrets.add(u.password);
        try {
          expandedSecrets.add(decodeURIComponent(u.password));
        } catch {
          // Ignore invalid percent-encoding
        }
      }
    } catch {
      // Not a URL
    }
  }

  const ordered = [...expandedSecrets].sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    text = text.split(secret).join('[REDACTED]');
  }

  text = text.replace(/[\r\n]+/g, ' ').trim();
  if (text.length > MAX_ERROR_MESSAGE_LENGTH) {
    return `${text.slice(0, MAX_ERROR_MESSAGE_LENGTH - 3)}...`;
  }
  return text || 'cloud_sync_error';
}

function mapDeltaKindToSpoolKind(deltaKind) {
  const lower = String(deltaKind || '').trim().toLowerCase();
  if (lower === 'alarm') return 'alarm';
  if (lower === 'audit') return 'audit';
  if (lower === 'event') return 'event';
  return 'telemetry';
}

function unwrapCloudItem(rawItem, fallbackNodeId) {
  const payload = rawItem?.payload;
  const isEnvelope = Boolean(payload && typeof payload === 'object' && payload.__edgeCloudEnvelope === true);
  const kind = isEnvelope
    ? String(payload.kind || rawItem?.kind || 'telemetry')
    : String(rawItem?.kind || 'telemetry');
  const cursor = isEnvelope ? (payload.cursor ?? null) : (rawItem?.cursor ?? null);
  const data = isEnvelope ? (payload.payload ?? null) : (payload ?? null);
  const sourceTimestampMs = Number.isFinite(Number(rawItem?.sourceTimestampMs))
    ? Math.trunc(Number(rawItem.sourceTimestampMs))
    : Date.now();

  return {
    idempotencyKey: String(rawItem?.idempotencyKey || ''),
    kind,
    cursor,
    sourceTimestampMs,
    sourceNodeId: String(rawItem?.sourceNodeId || fallbackNodeId || 'standalone-local'),
    payload: data,
  };
}

function createInMemoryFallbackSpool() {
  const map = new Map();
  let totalBytes = 0;
  return {
    async enqueue(item) {
      if (!item?.idempotencyKey || map.has(item.idempotencyKey)) {
        return { accepted: false, duplicate: Boolean(item?.idempotencyKey && map.has(item.idempotencyKey)), evicted: 0 };
      }
      const byteSize = Math.max(1, Buffer.byteLength(JSON.stringify(item.payload ?? null), 'utf8'));
      map.set(item.idempotencyKey, { ...item, byteSize });
      totalBytes += byteSize;
      return { accepted: true, duplicate: false, evicted: 0 };
    },
    async peekBatch(limit = 200) {
      return [...map.values()]
        .sort((a, b) => Number(a.sourceTimestampMs || 0) - Number(b.sourceTimestampMs || 0))
        .slice(0, limit);
    },
    async ackBatch(keys = []) {
      let removed = 0;
      for (const k of keys) {
        const existing = map.get(k);
        if (existing) {
          map.delete(k);
          totalBytes = Math.max(0, totalBytes - existing.byteSize);
          removed += 1;
        }
      }
      return removed;
    },
    async stats() {
      let oldestTimestampMs = null;
      let alarmCount = 0;
      for (const item of map.values()) {
        if (item.kind === 'alarm') alarmCount += 1;
        if (Number.isFinite(item.sourceTimestampMs)) {
          if (oldestTimestampMs === null || item.sourceTimestampMs < oldestTimestampMs) {
            oldestTimestampMs = item.sourceTimestampMs;
          }
        }
      }
      return {
        totalItems: map.size,
        totalBytes,
        liveCount: map.size,
        backfillCount: 0,
        alarmCount,
        droppedTelemetryCount: 0,
        droppedCriticalCount: 0,
        oldestTimestampMs,
      };
    },
    async close() {},
  };
}

/**
 * Create the Edge-to-Cloud Asynchronous Store-and-Forward Sync Adapter.
 *
 * @param {{
 *   getConfig?: () => Record<string, any>,
 *   getEnv?: () => Record<string, string | undefined>,
 *   getLocalNodeId?: () => string,
 *   getIsLeader?: () => boolean,
 *   projectId?: string,
 *   dataDir?: string | null,
 *   stateReplication?: { getDeltaSince?: (cursor: any, opts?: any) => Promise<any> } | null,
 *   spoolStorage?: { enqueue: Function, peekBatch: Function, ackBatch: Function, stats: Function, close?: Function } | null,
 *   audit?: { record?: (entry: any) => Promise<any> | any } | null,
 *   clock?: { nowMs?: () => number } | null,
 * }} [options]
 */
export function createCloudSyncAdapter({
  getConfig = null,
  getEnv = null,
  getLocalNodeId = null,
  getIsLeader = null,
  projectId = '',
  dataDir = null,
  stateReplication = null,
  spoolStorage = null,
  audit = null,
  clock = null,
} = {}) {
  const effectiveProjectId = String(projectId || '').trim() || 'default';

  function resolveConfig() {
    return typeof getConfig === 'function' ? (getConfig() || {}) : {};
  }

  function resolveEnv() {
    return typeof getEnv === 'function' ? (getEnv() || {}) : process.env;
  }

  function resolveLocalNodeId() {
    const id = typeof getLocalNodeId === 'function' ? getLocalNodeId() : 'standalone-local';
    return String(id || 'standalone-local').trim() || 'standalone-local';
  }

  function resolveIsLeader() {
    if (typeof getIsLeader !== 'function') return true;
    try {
      return Boolean(getIsLeader());
    } catch {
      return false;
    }
  }

  function nowMs() {
    return typeof clock?.nowMs === 'function' ? clock.nowMs() : Date.now();
  }

  function isCloudSyncEnabled(cfg = resolveConfig()) {
    return Boolean(
      cfg &&
      cfg.dbTopology === 'edge-sqlite-cloud-sync' &&
      cfg.cloudSync?.enabled === true &&
      typeof cfg.cloudSync?.provider === 'string' &&
      cfg.cloudSync.provider !== 'none'
    );
  }

  function resolveBatchSize(cfg = resolveConfig()) {
    const n = Number(cfg?.cloudSync?.batchSize);
    if (Number.isInteger(n) && n >= 1 && n <= 2000) return n;
    return DEFAULT_BATCH_SIZE;
  }

  function resolveFlushIntervalMs(cfg = resolveConfig()) {
    const n = Number(cfg?.cloudSync?.flushIntervalMs);
    if (Number.isInteger(n) && n >= 1000 && n <= 300000) return n;
    return DEFAULT_FLUSH_INTERVAL_MS;
  }

  // Dedicated disk-backed Store-and-Forward spool isolated under `<dataDir>/redundancy-cloud-spool`
  // so Edge-to-Cloud WAN outages NEVER collide with LAN peer replication spools or PLC polling.
  const spoolDir =
    typeof dataDir === 'string' && dataDir.trim()
      ? path.join(path.resolve(dataDir), 'redundancy-cloud-spool')
      : null;
  const stateFilePath = spoolDir ? path.join(spoolDir, 'cloud-sync-state.json') : null;

  const ownsSpool = !spoolStorage;
  let spool = spoolStorage;
  if (!spool) {
    if (spoolDir) {
      const initialCfg = resolveConfig();
      spool = createFileSpoolAdapter({
        dataDir: spoolDir,
        clusterId: initialCfg.clusterId || 'cluster-default',
        nodeId: resolveLocalNodeId(),
        maxItems: initialCfg.storeAndForward?.maxItems ?? 50000,
        maxBufferBytes: initialCfg.storeAndForward?.maxBufferBytes ?? (50 * 1024 * 1024),
      });
    } else {
      spool = createInMemoryFallbackSpool();
    }
  }

  function loadPersistedSyncState() {
    if (!stateFilePath) {
      return { lastPulledCursor: 0, lastSnapshotHash: null };
    }
    try {
      const raw = fs.readFileSync(stateFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      const cursorNum = Number(parsed?.lastPulledCursor);
      const restoredCursor = Number.isFinite(cursorNum) && cursorNum >= 0 ? Math.floor(cursorNum) : 0;
      const restoredHash =
        typeof parsed?.lastSnapshotHash === 'string' && parsed.lastSnapshotHash.trim().length > 0
          ? parsed.lastSnapshotHash.trim()
          : null;
      return { lastPulledCursor: restoredCursor, lastSnapshotHash: restoredHash };
    } catch {
      return { lastPulledCursor: 0, lastSnapshotHash: null };
    }
  }

  // Runtime state (NEVER stores raw tokens, passwords, or connection strings!)
  const persistedState = loadPersistedSyncState();
  let running = false;
  let closed = false;
  let inFlight = false;
  let activeFlushPromise = null;
  let timer = null;
  let consecutiveFailures = 0;
  let currentBackoffMs = 0;
  let lastSyncAtMs = null;
  let lastError = null;
  let lastPulledCursor = persistedState.lastPulledCursor;
  let lastSnapshotHash = persistedState.lastSnapshotHash;
  let cachedSpoolStats = emptySpoolStats();

  /**
   * Persist durable sync checkpoint (`lastPulledCursor`, `lastSnapshotHash`, `updatedAtMs`)
   * atomically via write-temp + rename so restarts NEVER re-pull historical rows or lose
   * content-hash dedup state.
   */
  function persistSyncState() {
    if (!stateFilePath) return;
    const tmpPath = `${stateFilePath}.tmp`;
    try {
      fs.mkdirSync(spoolDir, { recursive: true });
      const payload = JSON.stringify({
        lastPulledCursor,
        lastSnapshotHash,
        updatedAtMs: nowMs(),
      });
      fs.writeFileSync(tmpPath, payload, 'utf8');
      fs.renameSync(tmpPath, stateFilePath);
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore temp cleanup errors
      }
    }
  }

  /**
   * Canonicalize any JSON-serializable value with deterministically sorted object keys,
   * excluding volatile top-level snapshot fields (`version`, `capturedAtMs`) so idle
   * snapshots hash identically while any alarm/recipe/session/tag/historian change produces
   * a distinct deterministic SHA-256 content hash.
   */
  function canonicalizeSnapshotValue(value, isRoot = false) {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => canonicalizeSnapshotValue(item, false));
    }
    const out = {};
    const keys = Object.keys(value).sort();
    for (const k of keys) {
      if (isRoot && (k === 'version' || k === 'capturedAtMs')) {
        continue;
      }
      const v = value[k];
      if (v === undefined) continue;
      out[k] = canonicalizeSnapshotValue(v, false);
    }
    return out;
  }

  function computeSnapshotContentHash(snapshotPayload) {
    const canonical = canonicalizeSnapshotValue(snapshotPayload ?? null, true);
    return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  // Bounded LRU-like set of already-acked idempotency keys so idle ticks never re-enqueue
  // an identical cursor snapshot that was already durably committed to the cloud.
  const ackedKeys = new Set();

  // Lazily initialized PostgreSQL pool state (ONLY populated when provider === 'postgres')
  let pgPool = null;
  let pgPoolConnFingerprint = null;
  let pgTableEnsured = false;

  function rememberAckedKeys(keys) {
    for (const k of keys) {
      if (typeof k !== 'string' || !k) continue;
      if (ackedKeys.has(k)) {
        ackedKeys.delete(k);
      }
      ackedKeys.add(k);
      while (ackedKeys.size > MAX_TRACKED_ACKED_KEYS) {
        const oldest = ackedKeys.values().next().value;
        if (oldest === undefined) break;
        ackedKeys.delete(oldest);
      }
    }
  }

  async function refreshSpoolStatsSafe() {
    try {
      if (spool && typeof spool.stats === 'function') {
        const st = await spool.stats();
        if (st && typeof st === 'object') {
          cachedSpoolStats = { ...emptySpoolStats(), ...st };
        }
      }
    } catch {
      // Never allow spool stat errors to disrupt sync lifecycle
    }
  }

  async function recordAuditSafe(entry) {
    if (!audit || typeof audit.record !== 'function') return;
    try {
      await audit.record({
        projectId: effectiveProjectId,
        category: 'REDUNDANCY_CLOUD_SYNC',
        actor: 'system',
        nodeId: resolveLocalNodeId(),
        ...entry,
      });
    } catch {
      // Audit failures must never break Edge-to-Cloud sync
    }
  }

  async function closePgPoolSafe() {
    const active = pgPool;
    pgPool = null;
    pgPoolConnFingerprint = null;
    pgTableEnsured = false;
    if (active && typeof active.close === 'function') {
      try {
        await active.close();
      } catch {
        // Ignore pool shutdown errors
      }
    }
  }

  function collectActiveSecrets(cfg, env) {
    const secrets = [];
    const tokenEnvVar = cfg?.cloudSync?.tokenEnvVar || 'REDUNDANCY_CLOUD_SYNC_TOKEN';
    const dbEnvVar = cfg?.cloudSync?.databaseUrlEnvVar || 'REDUNDANCY_CLOUD_DATABASE_URL';
    if (env?.[tokenEnvVar]) secrets.push(String(env[tokenEnvVar]));
    if (env?.[dbEnvVar]) secrets.push(String(env[dbEnvVar]));
    if (env?.REDUNDANCY_CLOUD_SYNC_TOKEN) secrets.push(String(env.REDUNDANCY_CLOUD_SYNC_TOKEN));
    if (env?.REDUNDANCY_CLOUD_DATABASE_URL) secrets.push(String(env.REDUNDANCY_CLOUD_DATABASE_URL));
    return secrets;
  }

  /**
   * Validate target HTTP(S) URL strictly (fail-closed) before issuing any network request.
   */
  function validateHttpTargetUrl(rawUrl, cfg, activeSecrets) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return {
        ok: false,
        code: 'MISSING_TARGET_URL',
        error: 'Cloud sync targetUrl is not configured (set cloudSync.targetUrl or REDUNDANCY_CLOUD_SYNC_URL)',
      };
    }
    const trimmed = rawUrl.trim();
    if (/^https?:\/\/[^/]*@/.test(trimmed)) {
      return {
        ok: false,
        code: 'INVALID_TARGET_URL',
        error: 'Cloud sync targetUrl must not contain embedded credentials',
      };
    }

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return {
        ok: false,
        code: 'INVALID_TARGET_URL',
        error: 'Cloud sync targetUrl is not a valid URL',
      };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        code: 'INVALID_PROTOCOL',
        error: 'Cloud sync targetUrl must use https: or http: protocol',
      };
    }
    if (parsed.username || parsed.password) {
      return {
        ok: false,
        code: 'INVALID_TARGET_URL',
        error: 'Cloud sync targetUrl must not contain embedded credentials',
      };
    }
    if (isBlockedSsrfHostname(parsed.hostname)) {
      return {
        ok: false,
        code: 'SSRF_BLOCKED',
        error: sanitizeErrorMessage(
          `Cloud sync targetUrl blocked by SSRF guard (link-local, unspecified, or metadata host)`,
          activeSecrets
        ),
      };
    }

    // IEC 62443 transport security: require HTTPS for non-loopback endpoints unless explicitly opted in.
    if (
      parsed.protocol !== 'https:' &&
      !isLoopbackHostname(parsed.hostname) &&
      cfg?.cloudSync?.allowInsecureHttp !== true
    ) {
      return {
        ok: false,
        code: 'INSECURE_HTTP_BLOCKED',
        error: 'Cloud sync targetUrl must use HTTPS for non-loopback hosts unless allowInsecureHttp is enabled',
      };
    }

    return { ok: true, parsed };
  }

  /**
   * Push normalized batch items to a Cloud HTTP Ingest endpoint (VPS / AWS API Gateway / Azure Function).
   */
  function pushBatchHttpApi(items, cfg, env, activeSecrets) {
    return new Promise((resolve) => {
      const rawUrl = String(cfg?.cloudSync?.targetUrl || env?.REDUNDANCY_CLOUD_SYNC_URL || '').trim();
      const validated = validateHttpTargetUrl(rawUrl, cfg, activeSecrets);
      if (!validated.ok) {
        resolve({
          ok: false,
          status: 0,
          code: validated.code,
          error: sanitizeErrorMessage(validated.error, activeSecrets),
        });
        return;
      }

      const parsed = validated.parsed;
      const tokenEnvVar = cfg?.cloudSync?.tokenEnvVar || 'REDUNDANCY_CLOUD_SYNC_TOKEN';
      const token = String(env?.[tokenEnvVar] || '').trim();
      const nodeId = resolveLocalNodeId();
      const clusterId = String(cfg?.clusterId || 'cluster-default');

      const unwrappedItems = items.map((it) => unwrapCloudItem(it, nodeId));
      const keyDigest = crypto
        .createHash('sha256')
        .update(`${effectiveProjectId}\n${nodeId}\n${unwrappedItems.map((i) => i.idempotencyKey).join('\n')}`)
        .digest('hex');

      const bodyObj = {
        schema: SYNC_SCHEMA_VERSION,
        projectId: effectiveProjectId,
        clusterId,
        nodeId,
        sentAtMs: nowMs(),
        items: unwrappedItems,
      };

      let bodyBuf;
      try {
        bodyBuf = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      } catch (err) {
        resolve({
          ok: false,
          status: 0,
          code: 'SERIALIZE_ERROR',
          error: sanitizeErrorMessage(err, activeSecrets),
        });
        return;
      }

      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(bodyBuf.length),
        Accept: 'application/json',
        'X-NGX-Idempotency-Key': keyDigest,
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const isHttps = parsed.protocol === 'https:';
      const transportLib = isHttps ? https : http;
      const requestOptions = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        timeout: HTTP_TIMEOUT_MS,
        lookup: createSsrfPinnedLookup(),
        headers,
      };

      // IEC 62443-3-3 SC-8: Explicitly harden HTTPS transport (TLS 1.2+, strict cert verification,
      // plus optional custom enterprise CA trust anchor from env).
      if (isHttps) {
        requestOptions.minVersion = 'TLSv1.2';
        requestOptions.rejectUnauthorized = true;
        const caPath = String(
          env?.REDUNDANCY_CLOUD_TLS_CA_PATH || env?.REDUNDANCY_TLS_CA_PATH || ''
        ).trim();
        if (caPath) {
          try {
            const caPem = fs.readFileSync(path.resolve(caPath));
            if (!caPem || caPem.length === 0) {
              resolve({
                ok: false,
                status: 0,
                code: 'TLS_CA_ERROR',
                error: sanitizeErrorMessage(`Cloud sync TLS CA file "${caPath}" is empty`, activeSecrets),
              });
              return;
            }
            requestOptions.ca = caPem;
          } catch (err) {
            resolve({
              ok: false,
              status: 0,
              code: 'TLS_CA_ERROR',
              error: sanitizeErrorMessage(
                `Cloud sync TLS fail-closed: unable to read CA file: ${err?.message || err}`,
                activeSecrets
              ),
            });
            return;
          }
        }
      }

      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        resolve(result);
      };

      const req = transportLib.request(
        requestOptions,
        (res) => {
          const status = Number(res.statusCode || 0);

          // Fail-closed on HTTP 3xx redirects so an endpoint can never bounce credentials to an internal IP!
          if (status >= 300 && status < 400) {
            res.resume();
            req.destroy();
            finish({
              ok: false,
              status,
              code: 'REDIRECT_BLOCKED',
              error: `Cloud sync HTTP redirect (${status}) rejected fail-closed`,
            });
            return;
          }

          const chunks = [];
          let totalBytes = 0;

          res.on('data', (chunk) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > HTTP_MAX_RESPONSE_BYTES) {
              req.destroy();
              res.destroy();
              finish({
                ok: false,
                status,
                code: 'RESPONSE_TOO_LARGE',
                error: `Cloud sync response exceeded ${HTTP_MAX_RESPONSE_BYTES} byte limit`,
              });
              return;
            }
            chunks.push(buf);
          });

          res.on('end', () => {
            if (settled) return;
            const rawResp = totalBytes > 0 ? Buffer.concat(chunks, totalBytes).toString('utf8') : '';

            if (status >= 200 && status < 300) {
              // 204 No Content explicitly carries no response body.
              if (status === 204) {
                finish({
                  ok: true,
                  status,
                  pushed: unwrappedItems.length,
                });
                return;
              }

              // Strict 2xx JSON validation: reject captive portal HTML / proxy login pages / `{ ok: false }`
              // so spooled SCADA batches are NEVER prematurely ACKed and lost!
              let parsedResp = null;
              if (rawResp.trim()) {
                try {
                  parsedResp = JSON.parse(rawResp);
                } catch {
                  parsedResp = null;
                }
              }

              if (!parsedResp || typeof parsedResp !== 'object' || Array.isArray(parsedResp)) {
                finish({
                  ok: false,
                  status,
                  code: 'INVALID_RESPONSE_BODY',
                  error: sanitizeErrorMessage(
                    `Cloud ingest HTTP ${status} returned non-JSON or invalid response body (rejected fail-closed)`,
                    activeSecrets
                  ),
                });
                return;
              }

              if (parsedResp.ok === false) {
                const rejectMsg = parsedResp.error || parsedResp.message || 'Cloud ingest returned ok: false';
                finish({
                  ok: false,
                  status,
                  code: 'INGEST_REJECTED',
                  error: sanitizeErrorMessage(`Cloud ingest rejected batch: ${rejectMsg}`, activeSecrets),
                });
                return;
              }

              finish({
                ok: true,
                status,
                pushed: unwrappedItems.length,
              });
              return;
            }

            let parsedErr = '';
            if (rawResp.trim()) {
              try {
                const json = JSON.parse(rawResp);
                parsedErr = json?.error || json?.message || '';
              } catch {
                parsedErr = rawResp.slice(0, 160);
              }
            }
            finish({
              ok: false,
              status,
              code: `HTTP_${status}`,
              error: sanitizeErrorMessage(
                parsedErr ? `Cloud ingest HTTP ${status}: ${parsedErr}` : `Cloud ingest returned HTTP ${status}`,
                activeSecrets
              ),
            });
          });

          res.on('error', (err) => {
            finish({
              ok: false,
              status,
              code: 'RESPONSE_ERROR',
              error: sanitizeErrorMessage(err, activeSecrets),
            });
          });
        }
      );

      const hardTimer = setTimeout(() => {
        req.destroy();
        finish({
          ok: false,
          status: 0,
          code: 'TIMEOUT',
          error: `Cloud sync HTTP request timed out after ${HTTP_TIMEOUT_MS}ms`,
        });
      }, HTTP_TIMEOUT_MS);
      hardTimer.unref?.();

      req.on('timeout', () => {
        req.destroy();
        finish({
          ok: false,
          status: 0,
          code: 'TIMEOUT',
          error: `Cloud sync HTTP socket timed out after ${HTTP_TIMEOUT_MS}ms`,
        });
      });

      req.on('error', (err) => {
        finish({
          ok: false,
          status: 0,
          code: err?.code || 'NETWORK_ERROR',
          error: sanitizeErrorMessage(err, activeSecrets),
        });
      });

      req.end(bodyBuf);
    });
  }

  /**
   * Push normalized batch items to a Cloud PostgreSQL database (VPS PG / AWS RDS / Azure / Neon).
   * Lazily imports `pgPool.mjs` ONLY when `provider === 'postgres'` so Edge SQLite deployments
   * without PostgreSQL carry ZERO PG module overhead.
   */
  async function pushBatchPostgres(items, cfg, env, activeSecrets) {
    const dbEnvVar = cfg?.cloudSync?.databaseUrlEnvVar || 'REDUNDANCY_CLOUD_DATABASE_URL';
    const connectionString = String(env?.[dbEnvVar] || '').trim();
    if (!connectionString) {
      return {
        ok: false,
        code: 'MISSING_CLOUD_DATABASE_URL',
        error: `Cloud sync PostgreSQL URL env var "${dbEnvVar}" is not set`,
      };
    }

    const connFingerprint = crypto.createHash('sha256').update(connectionString).digest('hex');

    try {
      if (!pgPool || pgPoolConnFingerprint !== connFingerprint) {
        await closePgPoolSafe();
        const { createPgPool } = await import('../../runtime-pg/infrastructure/pgPool.mjs');
        pgPool = createPgPool({
          connectionString,
          env,
          max: 4,
          applicationName: 'ngx-edge-cloud-sync',
        });
        pgPoolConnFingerprint = connFingerprint;
        pgTableEnsured = false;
      }

      if (!pgTableEnsured) {
        await pgPool.query(CLOUD_SYNC_TABLE_DDL);
        pgTableEnsured = true;
      }

      const nodeId = resolveLocalNodeId();
      const unwrappedItems = items.map((it) => unwrapCloudItem(it, nodeId));

      await pgPool.withTx(async (client) => {
        for (const item of unwrappedItems) {
          await client.query(CLOUD_SYNC_INSERT_SQL, [
            effectiveProjectId,
            item.idempotencyKey,
            item.sourceNodeId || nodeId,
            item.kind,
            Math.trunc(Number(item.sourceTimestampMs) || nowMs()),
            JSON.stringify(item.payload ?? null),
          ]);
        }
      });

      return {
        ok: true,
        pushed: unwrappedItems.length,
      };
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'PG_SYNC_ERROR',
        error: sanitizeErrorMessage(err, activeSecrets),
      };
    }
  }

  /**
   * CloudSyncPort.pushBatch(items):
   * Push a batch of spooled or direct delta items to the configured cloud provider.
   * Never throws unhandled rejections; all errors are sanitized before returning.
   */
  async function pushBatch(items) {
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) {
      return { ok: true, pushed: 0 };
    }

    const cfg = resolveConfig();
    const env = resolveEnv();
    const activeSecrets = collectActiveSecrets(cfg, env);
    const provider = String(cfg?.cloudSync?.provider || 'none');

    if (provider === 'http-api') {
      return pushBatchHttpApi(list, cfg, env, activeSecrets);
    }
    if (provider === 'postgres') {
      return pushBatchPostgres(list, cfg, env, activeSecrets);
    }
    return {
      ok: false,
      code: 'UNSUPPORTED_PROVIDER',
      error: `Cloud sync provider "${provider}" is disabled or unsupported`,
    };
  }

  /**
   * Pull new chronological deltas from local StateReplicationPort and durably enqueue them
   * into the local disk spool BEFORE advancing `lastPulledCursor`.
   */
  async function pullAndEnqueueDeltas(cfg) {
    if (!stateReplication || typeof stateReplication.getDeltaSince !== 'function') {
      return { ok: true, enqueued: 0 };
    }

    const nodeId = resolveLocalNodeId();
    const pullTsMs = nowMs();
    const deltaRes = await stateReplication.getDeltaSince(lastPulledCursor, {
      projectId: effectiveProjectId,
    });

    const deltaItems = Array.isArray(deltaRes?.items) ? deltaRes.items : [];
    let enqueued = 0;

    for (const item of deltaItems) {
      if (!item || typeof item !== 'object') continue;
      const itemKind = String(item.kind || 'telemetry').trim() || 'telemetry';
      const itemCursor =
        item.cursor !== undefined && item.cursor !== null
          ? item.cursor
          : (deltaRes?.nextCursor ?? lastPulledCursor);

      let idempotencyKey;
      let snapshotHash = null;

      if (itemKind === 'state_snapshot') {
        snapshotHash = computeSnapshotContentHash(item.payload);
        // Skip unchanged idle snapshots to prevent cloud spam when no state changed.
        if (snapshotHash === lastSnapshotHash) {
          continue;
        }
        idempotencyKey = `${effectiveProjectId}:${nodeId}:state_snapshot:${snapshotHash.slice(0, 24)}`;
      } else {
        idempotencyKey = `${effectiveProjectId}:${nodeId}:${itemKind}:${itemCursor}`;
      }

      // Skip items whose exact deterministic idempotency key was already committed to cloud.
      if (ackedKeys.has(idempotencyKey)) {
        if (itemKind === 'state_snapshot' && snapshotHash && snapshotHash !== lastSnapshotHash) {
          lastSnapshotHash = snapshotHash;
          persistSyncState();
        }
        continue;
      }

      const rawTs = Number(item.sourceTimestampMs ?? item.payload?.capturedAtMs ?? pullTsMs);
      const sourceTimestampMs = Number.isFinite(rawTs) ? Math.trunc(rawTs) : pullTsMs;

      const res = await spool.enqueue({
        idempotencyKey,
        lane: 'live',
        kind: mapDeltaKindToSpoolKind(itemKind),
        sourceTimestampMs,
        sourceNodeId: nodeId,
        payload: {
          __edgeCloudEnvelope: true,
          kind: itemKind,
          cursor: itemCursor,
          payload: item.payload ?? null,
        },
      });

      if (!res || (res.accepted !== true && res.duplicate !== true)) {
        // Do NOT advance cursor or snapshot hash if local disk enqueue failed so zero deltas are lost!
        return {
          ok: false,
          enqueued,
          error: res?.reason || 'cloud_spool_enqueue_failed',
        };
      }

      if (res.accepted === true) {
        enqueued += 1;
      }

      if (itemKind === 'state_snapshot' && snapshotHash) {
        lastSnapshotHash = snapshotHash;
        persistSyncState();
      } else if (itemKind === 'historian') {
        const numericCursor = Number(itemCursor);
        if (Number.isFinite(numericCursor) && numericCursor > lastPulledCursor) {
          lastPulledCursor = Math.floor(numericCursor);
          persistSyncState();
        }
      }
    }

    // Advance & durably persist cursor ONLY after all deltas from this pull have been durably enqueued on disk!
    const nextCursor = Number(deltaRes?.nextCursor);
    if (Number.isFinite(nextCursor) && nextCursor > lastPulledCursor) {
      lastPulledCursor = Math.floor(nextCursor);
      persistSyncState();
    }

    return { ok: true, enqueued };
  }

  /**
   * CloudSyncPort.flushNow():
   * Pull new local deltas into the durable disk spool and drain chronological batches to Cloud.
   * Guarded against overlapping invocations (`inFlight`), leader-gated, and NEVER throws.
   */
  async function flushNow() {
    if (closed) {
      return { ok: true, skipped: true, reason: 'closed', pushed: 0 };
    }
    if (inFlight) {
      return { ok: true, skipped: true, reason: 'flush_in_flight', pushed: 0 };
    }

    const cfg = resolveConfig();
    if (!isCloudSyncEnabled(cfg)) {
      return { ok: true, skipped: true, reason: 'cloud_sync_disabled', pushed: 0 };
    }

    // Only ACTIVE_LEADER (or standalone Edge PC where getIsLeader() === true) drains to cloud
    // to prevent duplicate cloud writes from STANDBY_READY / FENCED nodes.
    if (!resolveIsLeader()) {
      return { ok: true, skipped: true, reason: 'not_leader', pushed: 0 };
    }

    inFlight = true;
    const env = resolveEnv();
    const activeSecrets = collectActiveSecrets(cfg, env);

    const runPromise = (async () => {
      let totalPushed = 0;

      try {
        // 1. Pull new deltas from local node:sqlite / runtimeBridge and durably enqueue into disk spool
        const pullRes = await pullAndEnqueueDeltas(cfg);
        if (!pullRes.ok) {
          consecutiveFailures += 1;
          currentBackoffMs = Math.min(
            MAX_BACKOFF_MS,
            BASE_BACKOFF_MS * Math.pow(2, Math.min(consecutiveFailures - 1, 10))
          );
          lastError = sanitizeErrorMessage(pullRes.error, activeSecrets);
          return {
            ok: false,
            pushed: 0,
            code: 'PULL_ENQUEUE_FAILED',
            error: lastError,
          };
        }

        // 2. Drain chronological batches from disk spool to configured Cloud provider
        const batchSize = resolveBatchSize(cfg);
        for (let round = 0; round < MAX_BATCHES_PER_FLUSH; round += 1) {
          if (closed) break;
          const batch = await spool.peekBatch(batchSize);
          if (!Array.isArray(batch) || batch.length === 0) {
            break;
          }

          const pushRes = await pushBatch(batch);
          if (!pushRes.ok) {
            const wasHealthy = consecutiveFailures === 0;
            consecutiveFailures += 1;
            currentBackoffMs = Math.min(
              MAX_BACKOFF_MS,
              BASE_BACKOFF_MS * Math.pow(2, Math.min(consecutiveFailures - 1, 10))
            );
            lastError = sanitizeErrorMessage(pushRes.error || pushRes.code || 'cloud_push_failed', activeSecrets);

            if (wasHealthy) {
              await recordAuditSafe({
                severity: 'warning',
                action: 'CLOUD_SYNC_DEGRADED',
                detail: `Edge-to-Cloud sync failed; deltas buffered safely in local disk spool (${lastError})`,
                metadata: {
                  provider: cfg.cloudSync?.provider || 'none',
                  code: pushRes.code || 'PUSH_FAILED',
                  consecutiveFailures,
                },
              });
            }

            return {
              ok: false,
              pushed: totalPushed,
              code: pushRes.code || 'PUSH_FAILED',
              error: lastError,
            };
          }

          // Commit ack to disk spool ONLY after cloud acknowledges the batch
          const batchKeys = batch.map((it) => it.idempotencyKey).filter(Boolean);
          await spool.ackBatch(batchKeys);
          rememberAckedKeys(batchKeys);
          totalPushed += batch.length;

          const recovered = consecutiveFailures > 0;
          consecutiveFailures = 0;
          currentBackoffMs = 0;
          lastError = null;
          lastSyncAtMs = nowMs();

          if (recovered) {
            await recordAuditSafe({
              severity: 'info',
              action: 'CLOUD_SYNC_RECOVERED',
              detail: `Edge-to-Cloud sync recovered and drained ${batch.length} buffered item(s)`,
              metadata: {
                provider: cfg.cloudSync?.provider || 'none',
                drainedBatchSize: batch.length,
              },
            });
          }

          if (batch.length < batchSize) {
            break;
          }
        }

        return {
          ok: true,
          pushed: totalPushed,
        };
      } catch (err) {
        consecutiveFailures += 1;
        currentBackoffMs = Math.min(
          MAX_BACKOFF_MS,
          BASE_BACKOFF_MS * Math.pow(2, Math.min(consecutiveFailures - 1, 10))
        );
        lastError = sanitizeErrorMessage(err, activeSecrets);
        return {
          ok: false,
          pushed: totalPushed,
          code: 'UNEXPECTED_ERROR',
          error: lastError,
        };
      } finally {
        await refreshSpoolStatsSafe();
        inFlight = false;
        activeFlushPromise = null;
      }
    })();

    activeFlushPromise = runPromise;
    return runPromise;
  }

  function scheduleNextTick() {
    if (!running || closed) return;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }

    const cfg = resolveConfig();
    if (!isCloudSyncEnabled(cfg)) {
      running = false;
      return;
    }

    const baseIntervalMs = resolveFlushIntervalMs(cfg);
    // Apply bounded exponential backoff (up to 60s) on failures; return to flushIntervalMs when healthy.
    const delayMs = consecutiveFailures > 0
      ? Math.min(MAX_BACKOFF_MS, Math.max(currentBackoffMs, BASE_BACKOFF_MS))
      : baseIntervalMs;

    timer = setTimeout(async () => {
      timer = null;
      if (!running || closed) return;
      try {
        await flushNow();
      } catch {
        // Never emit unhandled promise rejections from background timer
      }
      if (running && !closed) {
        scheduleNextTick();
      }
    }, delayMs);
    timer.unref?.();
  }

  /**
   * CloudSyncPort.start():
   * Starts asynchronous background Edge-to-Cloud sync timer when topology & cloudSync config are enabled.
   */
  function start() {
    if (closed) return;
    const cfg = resolveConfig();
    if (!isCloudSyncEnabled(cfg)) {
      stop();
      return;
    }
    if (running) {
      scheduleNextTick();
      return;
    }
    running = true;
    // Hydrate cached spool stats from any pre-existing disk spool on boot (non-blocking)
    refreshSpoolStatsSafe().catch(() => {});
    scheduleNextTick();
  }

  /**
   * CloudSyncPort.stop():
   * Stops the background sync timer without destroying the local disk spool (allows config reload).
   */
  function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const cfg = resolveConfig();
    if (cfg?.cloudSync?.provider !== 'postgres' && pgPool) {
      closePgPoolSafe().catch(() => {});
    }
  }

  /**
   * CloudSyncPort.close():
   * Cleanly shuts down the timer, awaits any in-flight flush, closes any lazy PG pool,
   * and closes the owned disk spool.
   */
  async function close() {
    closed = true;
    stop();
    if (activeFlushPromise) {
      try {
        await activeFlushPromise;
      } catch {
        // Ignore in-flight errors during shutdown
      }
    }
    await closePgPoolSafe();
    if (ownsSpool && spool && typeof spool.close === 'function') {
      try {
        await spool.close();
      } catch {
        // Ignore spool close errors
      }
    }
  }

  /**
   * CloudSyncPort.getStatus():
   * Returns strictly sanitized operational telemetry — ZERO tokens, passwords, or raw DB URLs.
   */
  function getStatus() {
    const cfg = resolveConfig();
    const enabled = isCloudSyncEnabled(cfg);
    const provider = String(cfg?.cloudSync?.provider || 'none');
    const healthy = enabled ? (consecutiveFailures === 0 && lastError === null) : true;

    return {
      enabled,
      provider,
      running,
      healthy,
      consecutiveFailures,
      lastSyncAtMs,
      lastError,
      lastPulledCursor,
      spoolStats: { ...cachedSpoolStats },
    };
  }

  return {
    pushBatch,
    flushNow,
    getStatus,
    start,
    stop,
    close,
  };
}
