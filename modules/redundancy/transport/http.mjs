// HTTP Transport Route Handler for Redundancy Module (`/api/modules/redundancy/*`).
// Separates strictly verified pre-auth endpoints (`handlePreAuth`: GET /health + HMAC-signed POST /peer/*)
// from RBAC-authenticated operator/admin endpoints (`handleHttp`: status, SSE stream, config, switchover, failback, spool, events, secret generator).

import crypto from 'node:crypto';
import { sanitizeJsonReviver } from '../../_core/httpUtils.mjs';
import {
  computeConfigHash,
  stripSecretsForExport,
  validateRedundancyConfig,
} from '../domain/schema.mjs';
import {
  allowedPeerOrigins,
  createReplayGuard,
} from '../domain/security.mjs';
import { calculateQuorum } from '../domain/election.mjs';

const MAX_PEER_BODY_BYTES = 1024 * 1024; // 1 MB
const MAX_CONFIG_BODY_BYTES = 256 * 1024; // 256 KB
const SSE_HEARTBEAT_MS = 2000;
const MAX_SSE_CLIENTS = 64;
const PEER_RATE_BUCKETS = new Map();

function checkPeerRateLimit(ip, maxPerMinute = 600) {
  const now = Date.now();
  const key = String(ip || 'unknown').slice(0, 80);
  let bucket = PEER_RATE_BUCKETS.get(key);
  if (!bucket || now - bucket.windowStart >= 60_000) {
    if (PEER_RATE_BUCKETS.size >= 1024) {
      for (const [k, v] of PEER_RATE_BUCKETS.entries()) {
        if (now - v.windowStart >= 60_000) PEER_RATE_BUCKETS.delete(k);
      }
      if (PEER_RATE_BUCKETS.size >= 1024) {
        const oldest = PEER_RATE_BUCKETS.keys().next().value;
        if (oldest !== undefined) PEER_RATE_BUCKETS.delete(oldest);
      }
    }
    bucket = { count: 0, windowStart: now };
    PEER_RATE_BUCKETS.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count <= maxPerMinute;
}

function isStrictAdminUser(user) {
  return Boolean(user && (user.is_admin === true || user.is_admin === 1 || user.isAdmin === true));
}

function sendJson(res, status, payload, extraHeaders = null) {
  if (!res || res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) res.setHeader(k, String(v));
    }
  }
  res.end(JSON.stringify(payload));
}

function sendBodyError(req, res, err, fallbackCode = 'BODY_ERROR') {
  const status = err?.status || 400;
  const isTooLarge = status === 413;
  sendJson(
    res,
    status,
    {
      ok: false,
      code: err?.code || fallbackCode,
      error: err?.message || 'Invalid request body.',
    },
    isTooLarge ? { Connection: 'close' } : null
  );
  if (isTooLarge) {
    req.destroy?.();
  }
}

function readRawBody(req, maxBytes = MAX_PEER_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.trunc(maxBytes) : MAX_PEER_BODY_BYTES;
    const declared = Number(req?.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.pause?.();
      reject(Object.assign(new Error(`Request payload exceeds ${limit} bytes.`), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limit) {
        req.pause?.();
        fail(Object.assign(new Error(`Request payload exceeds ${limit} bytes.`), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(total > 0 ? Buffer.concat(chunks, total).toString('utf8') : '');
    });

    req.on('error', (err) => {
      fail(Object.assign(new Error(err?.message || 'Body stream error.'), { status: 400, code: 'BODY_READ_ERROR' }));
    });

    req.on('aborted', () => {
      fail(Object.assign(new Error('Request stream aborted.'), { status: 400, code: 'REQUEST_ABORTED' }));
    });
  });
}

async function readJsonBody(req, maxBytes = MAX_CONFIG_BODY_BYTES) {
  const raw = await readRawBody(req, maxBytes);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw, sanitizeJsonReviver);
  } catch (err) {
    if (err?.status) throw err;
    throw Object.assign(new Error('Invalid JSON request body.'), { status: 400, code: 'INVALID_JSON' });
  }
}

function applyPeerCorsHeaders(req, res, config) {
  const origin = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  if (!origin) return false;
  const allowed = allowedPeerOrigins(config, { includeSyncUrls: false });
  if (!allowed.has(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  return true;
}

function resolveProjectId(url, body, ctx, fallbackProjectId = '') {
  const fromQuery = url?.searchParams?.get('projectId');
  const fromBody = body && typeof body === 'object' ? body.projectId : '';
  return String(fromQuery || fromBody || ctx?.runtimeProjectId || fallbackProjectId || '').trim();
}

/**
 * Create HTTP transport handler for `/api/modules/redundancy/*`.
 *
 * @param {{
 *   coordinator: any,
 *   getConfig: (projectId?: string) => Record<string, any>,
 *   saveConfig: (projectId: string, config: Record<string, any>, opts?: { actor?: string }) => Promise<any> | any,
 *   getSecret: () => string,
 *   getWitnessSecret?: () => string,
 *   getEvents?: (opts?: { limit?: number }) => any[],
 *   getNetworkInterfaces?: (() => Record<string, any>) | null,
 *   resolveAdmin?: ((req: any, ctx: any, projectId: string) => { allowed: boolean, status?: number, code?: string, error?: string, actor?: string }) | null,
 *   mode?: 'builder' | 'standalone',
 *   runtimeProjectId?: string | null,
 * }} deps
 */
export function createRedundancyHttpHandler({
  coordinator,
  getConfig,
  saveConfig,
  getSecret,
  getWitnessSecret = null,
  getEvents = () => [],
  getNetworkInterfaces = null,
  resolveAdmin = null,
  defaultResolveBuilderSession = null,
  mode = 'builder',
  runtimeProjectId = null,
} = {}) {
  let replayWindowMs = Number(getConfig()?.security?.replayWindowMs || 30000);
  let replayGuard = createReplayGuard({ windowMs: replayWindowMs });
  const activeSseCleanupFns = new Set();

  function getActiveReplayGuard(config) {
    const desired = Number(config?.security?.replayWindowMs || 30000);
    if (desired !== replayWindowMs) {
      replayWindowMs = desired;
      replayGuard = createReplayGuard({ windowMs: replayWindowMs });
    }
    return replayGuard;
  }

  /**
   * Build project-isolated Builder Designer preview status without leaking another project's config or events (HIGH-5).
   */
  function buildBuilderPreviewStatus(projectId) {
    const cfg = stripSecretsForExport(getConfig(projectId));
    const enabled = Boolean(cfg?.enabled && cfg?.mode !== 'standalone');
    const nodesList = Array.isArray(cfg?.nodes) ? cfg.nodes : [];
    const isGatewayTcp = cfg?.witness?.mode === 'gateway-tcp';
    const exclusiveWitness = Boolean(cfg?.witness?.mode && cfg.witness.mode !== 'none' && !isGatewayTcp);
    const { totalVoters, quorumRequired } = calculateQuorum(nodesList.length, exclusiveWitness);
    const quorumWarning = !enabled
      ? null
      : (isGatewayTcp
          ? 'non_exclusive_gateway_witness'
          : (nodesList.length === 2 && !exclusiveWitness ? 'no_witness_2_node' : null));

    const nodes = nodesList.map((node, idx) => ({
      id: node.id,
      name: node.name || node.id,
      priority: node.priority,
      group: node.group || '',
      baseUrl: node.baseUrl,
      syncUrl: node.syncUrl || '',
      isLocal: false,
      isLeader: idx === 0,
      reachable: false,
      state: 'DESIGN_PREVIEW',
      healthScore: 100,
      healthStatus: 'healthy',
      syncReady: true,
      configMatched: true,
      viaSync: node.syncUrl ? false : null,
      viaPlant: false,
      latencyMs: null,
      clockDriftMs: 0,
      epoch: 0,
      lastSeenMs: null,
    }));

    return {
      ok: true,
      enabled,
      mode: cfg?.mode || 'standalone',
      runtimeMode: 'builder',
      started: false,
      clusterId: cfg?.clusterId || 'cluster-default',
      projectId,
      localNodeId: 'builder-designer',
      identityError: null,
      state: enabled ? 'STANDBY_READY' : 'STANDALONE',
      clusterHealthMode: enabled ? 'REDUNDANT_HEALTHY' : 'STANDALONE',
      leaderNodeId: enabled ? (nodesList[0]?.id || null) : 'builder-designer',
      isLeader: false,
      canWrite: false,
      epoch: 0,
      fencingToken: null,
      syncReady: true,
      configHash: computeConfigHash(cfg),
      configMismatch: false,
      quorum: { totalVoters, quorumRequired, votes: 0, hasQuorum: false },
      quorumWarning,
      fencedReason: null,
      reason: 'builder_preview',
      maxClockDriftMs: 0,
      clockDriftWarning: false,
      localHealth: { score: 100, status: 'healthy', reasons: [] },
      witness: {
        enabled: Boolean(cfg?.witness && cfg.witness.mode !== 'none'),
        mode: cfg?.witness?.mode || 'none',
        granted: false,
        holderNodeId: null,
        epoch: null,
        latencyMs: 0,
        lastCheckedAtMs: null,
        error: null,
      },
      nodes,
      sharding: {
        ownedDeviceIds: [],
        pollableDeviceIds: [],
        assignments: [],
      },
      spool: {
        totalItems: 0,
        totalBytes: 0,
        liveCount: 0,
        backfillCount: 0,
        alarmCount: 0,
        droppedTelemetryCount: 0,
        droppedCriticalCount: 0,
        oldestTimestampMs: null,
      },
      sync: {
        lastSyncSentAtMs: null,
        lastSyncReceivedAtMs: null,
        lastCatchupAtMs: null,
      },
      config: cfg,
      updatedAtMs: Date.now(),
    };
  }

  /**
   * STRICTLY FAIL-CLOSED Admin Access Verification (C-05).
   * Never trusts body.actor, never accepts role string alone, always awaits async session resolvers.
   */
  async function checkAdminAccess(req, res, ctx, projectId) {
    // 1. Explicit test-injected hook when provided
    if (typeof resolveAdmin === 'function') {
      const check = await resolveAdmin(req, ctx, projectId);
      if (!check?.allowed) {
        sendJson(res, check?.status || 403, {
          ok: false,
          code: check?.code || 'ADMIN_REQUIRED',
          error: check?.error || 'Admin privileges required.',
        });
        return { ok: false };
      }
      return { ok: true, actor: String(check.actor || 'admin') };
    }

    // 2. Explicit denial flag from host/middleware
    if (ctx?.isAdmin === false) {
      sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required.' });
      return { ok: false };
    }

    // 3. Pre-attached authenticated session user from host middleware
    const attachedUser =
      req?.rbacSession?.user ||
      req?.rbacUser ||
      ctx?.rbacSession?.user ||
      ctx?.session?.user ||
      null;
    if (attachedUser) {
      if (!isStrictAdminUser(attachedUser)) {
        sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required.' });
        return { ok: false };
      }
      return { ok: true, actor: String(attachedUser.username || attachedUser.id || 'admin') };
    }

    // 4. Standalone RBAC session verification via ctx.rbacAdmin when req.rbacSession wasn't pre-attached
    if (ctx?.rbacAdmin && typeof ctx.rbacAdmin.resolveProjectSessionFromRequest === 'function') {
      const session = await ctx.rbacAdmin.resolveProjectSessionFromRequest(req, projectId || runtimeProjectId);
      if (!session?.authenticated || !session?.user) {
        sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Authentication required.' });
        return { ok: false };
      }
      if (!isStrictAdminUser(session.user)) {
        sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required.' });
        return { ok: false };
      }
      return { ok: true, actor: String(session.user.username || session.user.id || 'admin') };
    }

    // 5. Builder session verification via ctx.resolveBuilderSession (awaited!)
    const builderResolver = typeof ctx?.resolveBuilderSession === 'function'
      ? ctx.resolveBuilderSession
      : defaultResolveBuilderSession;
    if (typeof builderResolver === 'function') {
      const session = await builderResolver(req);
      if (!session?.authenticated || !session?.user) {
        sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Authentication required.' });
        return { ok: false };
      }
      if (!isStrictAdminUser(session.user)) {
        sendJson(res, 403, { ok: false, code: 'ADMIN_REQUIRED', error: 'Admin privileges required.' });
        return { ok: false };
      }
      return { ok: true, actor: String(session.user.username || session.user.id || 'admin') };
    }

    // 6. STRICTLY FAIL-CLOSED default: no verified admin session resolved
    sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Authentication required.' });
    return { ok: false };
  }

  const PEER_ROUTES = new Set([
    '/peer/heartbeat',
    '/peer/state-sync',
    '/peer/snapshot',
    '/peer/switchover',
    '/peer/command',
  ]);

  /**
   * Pre-auth route handler invoked BEFORE RBAC login gate in standalone server.
   * Handles ONLY:
   *   - GET / OPTIONS /health (minimal non-sensitive discovery + peer-origin CORS)
   *   - POST /peer/* (HMAC-SHA256 + Replay Guard verified)
   * Returns `true` if handled, `false` otherwise.
   */
  async function handlePreAuth(req, res, subPath, url) {
    const cleanPath = subPath && subPath !== '' ? subPath : '/';
    const method = (req.method || 'GET').toUpperCase();

    // 1. Minimal non-sensitive discovery endpoint + strict peer-origin CORS
    if (cleanPath === '/health') {
      const config = getConfig();
      applyPeerCorsHeaders(req, res, config);
      if (method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return true;
      }
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      sendJson(res, 200, coordinator.getPublicHealth());
      return true;
    }

    // 2. HMAC-SHA256 + Replay Guard authenticated peer-to-peer endpoints
    if (PEER_ROUTES.has(cleanPath)) {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // Phase 6 (M-3): Bounded per-IP rate limiting on pre-auth peer endpoints
      const peerIp = String(req?.socket?.remoteAddress || 'unknown');
      if (!checkPeerRateLimit(peerIp)) {
        sendJson(res, 429, { ok: false, code: 'RATE_LIMITED', error: 'Too many peer requests from this IP.' });
        return true;
      }

      let rawBody;
      try {
        rawBody = await readRawBody(req, MAX_PEER_BODY_BYTES);
      } catch (err) {
        sendBodyError(req, res, err, 'BODY_ERROR');
        return true;
      }

      const config = getConfig();
      const secret = String(getSecret?.() || '').trim();
      const localNodeId = coordinator.getLocalNodeId?.() || '';
      const peerIds = Array.isArray(config?.nodes)
        ? config.nodes.map((n) => n?.id).filter((id) => Boolean(id) && id !== localNodeId)
        : [];
      const expectedNodeIds = peerIds.length > 0
        ? peerIds
        : (Array.isArray(config?.nodes) ? config.nodes.map((n) => n?.id).filter(Boolean) : []);

      const signPath = url
        ? `${url.pathname}${url.search}`
        : (req.url || `/api/modules/redundancy${cleanPath}`);

      const guard = getActiveReplayGuard(config);
      const auth = guard.verify({
        secret,
        expectedNodeIds,
        expectedClusterId: config?.clusterId || null,
        expectedTargetNodeId: localNodeId || null,
        method: 'POST',
        path: signPath,
        body: rawBody,
        headers: req.headers,
      });

      if (!auth.ok) {
        sendJson(res, 401, {
          ok: false,
          code: auth.code,
          error: auth.reason,
        });
        return true;
      }

      let body;
      try {
        body = rawBody.trim() ? JSON.parse(rawBody, sanitizeJsonReviver) : {};
      } catch (err) {
        sendJson(res, 400, { ok: false, code: err?.code || 'INVALID_JSON', error: err?.status ? err.message : 'Invalid JSON peer payload.' });
        return true;
      }

      let result;
      if (cleanPath === '/peer/heartbeat') {
        result = await coordinator.handleIncomingHeartbeat(body, { fromNodeId: auth.nodeId });
      } else if (cleanPath === '/peer/state-sync') {
        result = await coordinator.handleIncomingStateSync(body, { fromNodeId: auth.nodeId });
      } else if (cleanPath === '/peer/snapshot') {
        result = await coordinator.handleIncomingSnapshotRequest(body, { fromNodeId: auth.nodeId });
      } else if (cleanPath === '/peer/switchover') {
        result = await coordinator.handleIncomingSwitchover(body, { fromNodeId: auth.nodeId });
      } else if (cleanPath === '/peer/command') {
        result = await coordinator.handleIncomingCommand(body, { fromNodeId: auth.nodeId });
      }

      const status = result?.ok === false
        ? (result.code === 'STALE_EPOCH_FENCED' || result.code === 'ACTIVE_LEADER_REJECTS_SYNC' ? 409 : 400)
        : 200;
      sendJson(res, status, result || { ok: true });
      return true;
    }

    return false;
  }

  /**
   * RBAC-authenticated HTTP route handler for `/api/modules/redundancy/*`.
   */
  async function handleHttp(req, res, subPath, url, ctx = {}) {
    const cleanPath = subPath && subPath !== '' ? subPath : '/';
    const method = (req.method || 'GET').toUpperCase();

    // Allow pre-auth endpoints if routed directly through handleHttp (HMAC still strictly enforced)
    if (cleanPath === '/health' || PEER_ROUTES.has(cleanPath)) {
      return handlePreAuth(req, res, cleanPath, url);
    }

    // GET /status (or GET /)
    if (cleanPath === '/status' || cleanPath === '/') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      if (mode === 'builder') {
        const projectId = resolveProjectId(url, null, ctx, runtimeProjectId);
        sendJson(res, 200, buildBuilderPreviewStatus(projectId));
        return true;
      }
      const status = await coordinator.getStatus();
      sendJson(res, 200, status);
      return true;
    }

    // GET /stream (SSE live status updates + 2s heartbeat, capped at MAX_SSE_CLIENTS)
    if (cleanPath === '/stream') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      if (activeSseCleanupFns.size >= MAX_SSE_CLIENTS) {
        sendJson(res, 503, {
          ok: false,
          code: 'TOO_MANY_SSE_CLIENTS',
          error: `Maximum concurrent SSE streams (${MAX_SSE_CLIENTS}) reached.`,
        });
        return true;
      }

      const streamProjectId = resolveProjectId(url, null, ctx, runtimeProjectId);

      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      const writeEvent = (eventName, payload) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
        } catch {
          cleanup();
        }
      };

      const unsub = mode === 'builder'
        ? () => {}
        : coordinator.subscribe((statusPayload) => {
            writeEvent('status', statusPayload);
          });

      const hbTimer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }
        try {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        } catch {
          cleanup();
        }
      }, SSE_HEARTBEAT_MS);
      hbTimer.unref?.();

      let cleaned = false;
      function cleanup() {
        if (cleaned) return;
        cleaned = true;
        clearInterval(hbTimer);
        unsub();
        activeSseCleanupFns.delete(cleanup);
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end();
          } catch {
            // Ignore stream close errors
          }
        }
      }

      activeSseCleanupFns.add(cleanup);
      req.on('close', cleanup);
      res.on('close', cleanup);

      try {
        const initialStatus = mode === 'builder'
          ? buildBuilderPreviewStatus(streamProjectId)
          : await coordinator.getStatus();
        writeEvent('status', initialStatus);
      } catch {
        cleanup();
      }
      return true;
    }

    // GET /config & POST /config
    if (cleanPath === '/config') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, ctx, runtimeProjectId);
        const cfg = stripSecretsForExport(getConfig(projectId));
        const clusterSecret = String(getSecret?.() || '').trim();
        const witnessSecret = String(getWitnessSecret?.() || '').trim();
        sendJson(res, 200, {
          ok: true,
          projectId,
          mode,
          config: cfg,
          configHash: computeConfigHash(cfg),
          secretConfigured: clusterSecret.length >= 16,
          witnessSecretConfigured: witnessSecret.length >= 16,
        });
        return true;
      }

      if (method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req, MAX_CONFIG_BODY_BYTES);
        } catch (err) {
          sendBodyError(req, res, err, 'INVALID_JSON');
          return true;
        }

        const projectId = resolveProjectId(url, body, ctx, runtimeProjectId);
        const adminCheck = await checkAdminAccess(req, res, ctx, projectId);
        if (!adminCheck.ok) return true;

        const rawConfig = body?.config && typeof body.config === 'object' ? body.config : body;
        const validated = validateRedundancyConfig(rawConfig);
        if (!validated.ok) {
          sendJson(res, 400, {
            ok: false,
            code: 'INVALID_CONFIG',
            error: validated.errors.join('; '),
            errors: validated.errors,
          });
          return true;
        }

        const cleanConfig = stripSecretsForExport(validated.config);
        const saved = await saveConfig(projectId, cleanConfig, { actor: adminCheck.actor });
        const finalConfig = stripSecretsForExport(saved?.config || cleanConfig);

        sendJson(res, 200, {
          ok: true,
          projectId,
          config: finalConfig,
          configHash: computeConfigHash(finalConfig),
          localNodeId: saved?.localNodeId || '',
          identityError: saved?.identityError || null,
        });
        return true;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // GET /network-interfaces (admin-only — IEC 62443: NEVER expose internal NIC inventory pre-auth or to non-admins)
    if (cleanPath === '/network-interfaces') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx, runtimeProjectId);
      const adminCheck = await checkAdminAccess(req, res, ctx, projectId);
      if (!adminCheck.ok) return true;

      const detected = typeof getNetworkInterfaces === 'function' ? getNetworkInterfaces() : null;
      sendJson(res, 200, {
        ok: true,
        hostname: String(detected?.hostname || ''),
        listeningPort: Number(detected?.listeningPort || 4800),
        bindHost: String(detected?.bindHost || ''),
        protocol: String(detected?.protocol || 'http'),
        recommendedBaseUrl: String(detected?.recommendedBaseUrl || ''),
        interfaces: Array.isArray(detected?.interfaces) ? detected.interfaces : [],
      });
      return true;
    }

    // POST /switchover (admin-only)
    if (cleanPath === '/switchover') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      let body;
      try {
        body = await readJsonBody(req, 32 * 1024);
      } catch (err) {
        sendBodyError(req, res, err, 'INVALID_JSON');
        return true;
      }
      const projectId = resolveProjectId(url, body, ctx, runtimeProjectId);
      const adminCheck = await checkAdminAccess(req, res, ctx, projectId);
      if (!adminCheck.ok) return true;

      const targetNodeId = String(body?.targetNodeId || '').trim();
      const result = await coordinator.requestManualSwitchover(targetNodeId, adminCheck.actor);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    // POST /failback (admin-only)
    if (cleanPath === '/failback') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      let body = {};
      try {
        body = await readJsonBody(req, 32 * 1024);
      } catch (err) {
        sendBodyError(req, res, err, 'INVALID_JSON');
        return true;
      }
      const projectId = resolveProjectId(url, body, ctx, runtimeProjectId);
      const adminCheck = await checkAdminAccess(req, res, ctx, projectId);
      if (!adminCheck.ok) return true;

      const result = await coordinator.requestManualFailback(adminCheck.actor);
      sendJson(res, result.ok ? 200 : 400, result);
      return true;
    }

    // GET /spool
    if (cleanPath === '/spool') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const stats = await coordinator.getSpoolStats();
      sendJson(res, 200, { ok: true, stats });
      return true;
    }

    // POST /spool/flush (admin-only)
    if (cleanPath === '/spool/flush') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      let body = {};
      try {
        body = await readJsonBody(req, 32 * 1024);
      } catch (err) {
        sendBodyError(req, res, err, 'INVALID_JSON');
        return true;
      }
      const projectId = resolveProjectId(url, body, ctx, runtimeProjectId);
      const adminCheck = await checkAdminAccess(req, res, ctx, projectId);
      if (!adminCheck.ok) return true;

      const maxBatch = Number.isInteger(body?.maxBatch) ? body.maxBatch : undefined;
      const result = await coordinator.flushSpool({ maxBatch });
      sendJson(res, result.ok ? 200 : 500, result);
      return true;
    }

    // GET /events (filtered by projectId when provided — HIGH-5)
    if (cleanPath === '/events') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const rawLimit = Number(url?.searchParams?.get('limit'));
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 100;
      const projectId = resolveProjectId(url, null, ctx, runtimeProjectId);
      const events = getEvents({ limit, projectId });
      sendJson(res, 200, { ok: true, events });
      return true;
    }

    // POST /generate-secret (admin-only CSPRNG 32-byte hex secret — NEVER persisted!)
    if (cleanPath === '/generate-secret') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx, runtimeProjectId);
      const adminCheck = await checkAdminAccess(req, res, ctx, projectId);
      if (!adminCheck.ok) return true;

      const cfg = getConfig(projectId);
      const secret = crypto.randomBytes(32).toString('hex');
      const envVar = cfg?.security?.secretEnvVar || cfg?.secretEnvVar || 'REDUNDANCY_CLUSTER_SECRET';

      sendJson(res, 200, {
        ok: true,
        secret,
        envVar,
        warning: 'Copy this secret into each cluster node .env file. It is NEVER stored in project.json or the database.',
      });
      return true;
    }

    return false;
  }

  function close() {
    for (const cleanup of [...activeSseCleanupFns]) {
      cleanup();
    }
    activeSseCleanupFns.clear();
  }

  return {
    handlePreAuth,
    handleHttp,
    close,
  };
}
