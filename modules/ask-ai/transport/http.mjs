// HTTP Transport Dispatcher for Ask AI (`/api/modules/ask-ai/*`).
// Security & resilience controls:
// - Bounded JSON body (<= 24 KB)
// - Strict Origin / Referer / Sec-Fetch-Site / Content-Type CSRF guard
// - Strict Project Tenant Isolation (403 PROJECT_FORBIDDEN on mismatched bound projectId or mod_auth scope)
// - AuthPort enforcement (mod_auth RBAC OR standalone issued admin session token via POST /admin-session)
// - Concurrency semaphore (max 4 global, max 1 per actor) + atomic `cleaningInProgress` lock
// - O(1) amortized bounded sliding-window rate limiter keyed strictly on verified identity / remote IP
// - AuditPort emission on every privileged action, chat query, and failed/denied chat attempt (zero secrets)
// - Full error & blast-radius isolation (never crashes host SCADA server)

import { answerQuestion } from '../application/answerQuestion.mjs';
import { cleanRuntimeData } from '../application/cleanRuntimeData.mjs';
import { getMessages, listConversations } from '../application/manageConversations.mjs';
import { listTagKnowledge, saveTagKnowledge } from '../application/manageKnowledge.mjs';
import {
  getAskAiStatus,
  loadModels,
  saveSettings,
  testSavedConnection,
} from '../application/manageSettings.mjs';
import { AskAiError, assertUuid, publicError } from '../domain/errors.mjs';
import { assertAuditPort } from '../ports/auditPort.mjs';
import { assertAuthPort } from '../ports/authPort.mjs';
import { assertDataPort } from '../ports/dataPort.mjs';
import { assertModelPort } from '../ports/modelPort.mjs';
import { assertSecretPort } from '../ports/secretPort.mjs';

const MAX_BODY_BYTES = 24 * 1024;
const DEFAULT_MAX_GLOBAL_CONCURRENCY = 4;
const DEFAULT_MAX_ACTOR_CONCURRENCY = 1;
const DEFAULT_RATE_LIMIT_PER_MIN = 20;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_BUCKETS = 1024;
const RATE_PRUNE_INTERVAL_MS = 10_000;
const ADMIN_SESSION_RATE_LIMIT_PER_MIN = 10;

function sendJson(res, status, payload, extraHeaders = null) {
  if (!res || res.destroyed || res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) res.setHeader(k, String(v));
    }
  }
  res.end(JSON.stringify(payload));
}

async function readBoundedJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const declared = Number(req?.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume?.();
    throw new AskAiError('REQUEST_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413);
  }

  let totalBytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new AskAiError('REQUEST_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`, 413);
    }
    chunks.push(buf);
  }

  if (totalBytes === 0) return {};
  const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
  if (!raw) return {};

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AskAiError('INVALID_JSON', 'Request body must be a JSON object.', 400);
    }
    return parsed;
  } catch (err) {
    if (err instanceof AskAiError) throw err;
    throw new AskAiError('INVALID_JSON', 'Request body must contain valid JSON.', 400);
  }
}

/**
 * M7(1): Hardened CSRF defense checking Sec-Fetch-Site, Origin, Referer (when Origin absent),
 * and requiring `application/json` Content-Type on POST endpoints (preventing simple-form CSRF).
 */
function assertCsrfSafe(req, method) {
  const secFetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    throw new AskAiError('ORIGIN_DENIED', 'Cross-site requests to Ask AI are not permitted.', 403);
  }

  const reqHost = String(req?.headers?.host || '').trim().toLowerCase();
  const origin = req?.headers?.origin;
  if (typeof origin === 'string' && origin.trim()) {
    let originHost;
    try {
      originHost = new URL(origin.trim()).host.toLowerCase();
    } catch {
      throw new AskAiError('ORIGIN_DENIED', 'Invalid Origin header.', 403);
    }
    if (!reqHost || originHost !== reqHost) {
      throw new AskAiError('ORIGIN_DENIED', 'Use Ask AI from the same runtime origin.', 403);
    }
  } else {
    const referer = req?.headers?.referer;
    if (typeof referer === 'string' && referer.trim()) {
      let refHost;
      try {
        refHost = new URL(referer.trim()).host.toLowerCase();
      } catch {
        throw new AskAiError('ORIGIN_DENIED', 'Invalid Referer header.', 403);
      }
      if (!reqHost || refHost !== reqHost) {
        throw new AskAiError('ORIGIN_DENIED', 'Cross-origin Referer is not permitted for Ask AI.', 403);
      }
    }
  }

  if (method === 'POST') {
    const contentType = String(req?.headers?.['content-type'] || '').trim().toLowerCase();
    if (!contentType.startsWith('application/json')) {
      throw new AskAiError(
        'UNSUPPORTED_MEDIA_TYPE',
        'POST requests to Ask AI must use Content-Type: application/json.',
        415,
      );
    }
  }
}

/**
 * H1: O(1) amortized bounded sliding-window rate limiter with max 1024 entries
 * and throttled pruning (at most once per 10 seconds) so 24/7 SCADA hosts never suffer O(N^2) pauses.
 */
function createSlidingWindowLimiter(
  limitPerMinute,
  { windowMs = RATE_WINDOW_MS, maxBuckets = RATE_MAX_BUCKETS } = {},
) {
  /** @type {Map<string, number[]>} */
  const buckets = new Map();
  let lastPruneMs = 0;

  function checkAndRecord(key, nowMs = Date.now()) {
    const k = String(key || 'anonymous');
    const cutoff = nowMs - windowMs;

    let stamps = buckets.get(k);
    if (!stamps) {
      if (buckets.size >= maxBuckets) {
        if (nowMs - lastPruneMs >= RATE_PRUNE_INTERVAL_MS) {
          lastPruneMs = nowMs;
          for (const [bk, arr] of buckets.entries()) {
            if (arr.length === 0 || arr[arr.length - 1] <= cutoff) {
              buckets.delete(bk);
            }
          }
        }
        // Evict oldest entry in O(1) if still at cap
        if (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey !== undefined) buckets.delete(oldestKey);
        }
      }
      stamps = [];
      buckets.set(k, stamps);
    } else {
      // Refresh LRU insertion order in O(1)
      buckets.delete(k);
      buckets.set(k, stamps);
    }

    while (stamps.length > 0 && stamps[0] <= cutoff) {
      stamps.shift();
    }
    if (stamps.length >= limitPerMinute) {
      const oldest = stamps[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec };
    }
    stamps.push(nowMs);
    return { allowed: true, retryAfterSec: 0 };
  }

  return { checkAndRecord };
}

function normalizeRoute(subPath) {
  const clean = String(subPath || '/').split('?')[0].replace(/^\/+|\/+$/g, '');
  return clean.toLowerCase();
}

/**
 * Create the HTTP request handler for `/api/modules/ask-ai/*`.
 *
 * @param {{
 *   dataPort: any,
 *   modelPort: any,
 *   secretPort: any,
 *   authPort: any,
 *   auditPort: any,
 *   defaultProjectId?: string | null,
 *   allowLocalProvider?: boolean,
 *   maxGlobalConcurrency?: number,
 *   maxActorConcurrency?: number,
 *   rateLimitPerMinute?: number,
 * }} deps
 */
export function createAskAiHttpHandler({
  dataPort,
  modelPort,
  secretPort,
  authPort,
  auditPort,
  defaultProjectId = null,
  projectIdAlias = null,
  allowLocalProvider = false,
  configuredDbEngine = null,
  pgUnavailable = false,
  maxGlobalConcurrency = DEFAULT_MAX_GLOBAL_CONCURRENCY,
  maxActorConcurrency = DEFAULT_MAX_ACTOR_CONCURRENCY,
  rateLimitPerMinute = DEFAULT_RATE_LIMIT_PER_MIN,
}) {
  assertDataPort(dataPort);
  assertModelPort(modelPort);
  assertSecretPort(secretPort);
  assertAuthPort(authPort);
  assertAuditPort(auditPort);

  let activeGlobal = 0;
  let cleaningInProgress = false;
  /** @type {Map<string, number>} */
  const activeByActor = new Map();
  const expensiveRateLimiter = createSlidingWindowLimiter(rateLimitPerMinute);
  const adminLoginRateLimiter = createSlidingWindowLimiter(ADMIN_SESSION_RATE_LIMIT_PER_MIN);

  function assertNotCleaning() {
    if (cleaningInProgress) {
      throw new AskAiError(
        'BUSY',
        'Ask AI runtime cleanup is currently in progress. Please retry shortly.',
        429,
      );
    }
  }

  function acquireSlot(actorKey) {
    assertNotCleaning();
    const actorActive = activeByActor.get(actorKey) || 0;
    if (activeGlobal >= maxGlobalConcurrency || actorActive >= maxActorConcurrency) {
      throw new AskAiError(
        'BUSY',
        'Ask AI is currently processing another request. Please wait a moment and retry.',
        429,
      );
    }
    activeGlobal += 1;
    activeByActor.set(actorKey, actorActive + 1);
  }

  function releaseSlot(actorKey) {
    activeGlobal = Math.max(0, activeGlobal - 1);
    const cur = (activeByActor.get(actorKey) || 1) - 1;
    if (cur <= 0) activeByActor.delete(actorKey);
    else activeByActor.set(actorKey, cur);
  }

  /**
   * C2: Strict Project Tenant Isolation.
   * - If bound to a single runtime project (`ctx.runtimeProjectId` or `defaultProjectId`),
   *   reject ANY client-supplied `projectId` that differs with `403 PROJECT_FORBIDDEN`!
   * - In `mod_auth` mode, verify `actor.projectId` / `actor.allowedProjectIds` authorizes the resolved project!
   */
  function resolveAndAuthorizeProjectId(input, url, ctx, actor) {
    const clientRaw =
      (typeof input?.projectId === 'string' && input.projectId.trim()) ||
      (typeof url?.searchParams?.get === 'function' && (url.searchParams.get('projectId') || '').trim()) ||
      '';

    const boundProjectId =
      (typeof ctx?.runtimeProjectId === 'string' && ctx.runtimeProjectId.trim()) ||
      (typeof defaultProjectId === 'string' && defaultProjectId.trim()) ||
      '';
    const acceptedAlias =
      (typeof ctx?.runtimeProjectIdAlias === 'string' && ctx.runtimeProjectIdAlias.trim()) ||
      (typeof projectIdAlias === 'string' && projectIdAlias.trim()) ||
      '';

    let resolved = '';
    if (boundProjectId) {
      if (clientRaw && clientRaw !== boundProjectId && !(acceptedAlias && clientRaw === acceptedAlias)) {
        throw new AskAiError(
          'PROJECT_FORBIDDEN',
          'Requested projectId does not match this runtime project scope.',
          403,
        );
      }
      resolved = boundProjectId;
    } else {
      resolved = clientRaw;
    }

    if (!resolved) {
      throw new AskAiError('MISSING_PROJECT_ID', 'projectId is required.', 400);
    }

    if (dataPort.getMode() === 'pg') {
      resolved = assertUuid(resolved, 'projectId');
    }

    // C2: In mod_auth multi-project mode, enforce user's authorized project scope fail-closed!
    if (actor?.authMode === 'mod_auth') {
      if (Array.isArray(actor.allowedProjectIds)) {
        if (!actor.allowedProjectIds.includes(resolved)) {
          throw new AskAiError(
            'PROJECT_FORBIDDEN',
            'Your session is not authorized to access this project.',
            403,
          );
        }
      } else if (typeof actor.projectId === 'string' && actor.projectId.trim()) {
        if (actor.projectId.trim() !== resolved) {
          throw new AskAiError(
            'PROJECT_FORBIDDEN',
            'Your session is not authorized to access this project.',
            403,
          );
        }
      } else if (!boundProjectId) {
        throw new AskAiError(
          'PROJECT_FORBIDDEN',
          'Your session does not specify an authorized project scope.',
          403,
        );
      }
    }

    return resolved;
  }

  /**
   * Handle an incoming HTTP request routed to `/api/modules/ask-ai/*`.
   *
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} subPath
   * @param {URL} url
   * @param {Record<string, any>} [ctx]
   * @returns {Promise<boolean>}
   */
  return async function handleHttp(req, res, subPath, url, ctx = {}) {
    const method = String(req?.method || 'GET').toUpperCase();
    const route = normalizeRoute(subPath);
    const parsedUrl = url instanceof URL ? url : new URL(req.url || '/', 'http://localhost');

    let slotActorKey = null;
    let acquiredCleanLock = false;
    let controller = null;
    let closeListener = null;
    let resolvedProjectId = null;
    let resolvedActor = null;

    try {
      if (method !== 'GET' && method !== 'POST') {
        throw new AskAiError('METHOD_NOT_ALLOWED', 'Only GET and POST requests are supported.', 405);
      }

      // Strict CSRF guard on every route (including POST Content-Type: application/json)
      assertCsrfSafe(req, method);

      const input = method === 'POST' ? await readBoundedJsonBody(req) : {};

      // Standalone PIN / Admin Token exchange endpoint (strictly IP rate-limited & audited)
      if (route === 'admin-session' && method === 'POST') {
        const ipKey = String(req?.socket?.remoteAddress || 'loopback');
        const rl = adminLoginRateLimiter.checkAndRecord(ipKey);
        if (!rl.allowed) {
          sendJson(
            res,
            429,
            {
              ok: false,
              code: 'RATE_LIMITED',
              error: 'Too many admin unlock attempts. Please wait and retry.',
            },
            { 'Retry-After': rl.retryAfterSec },
          );
          return true;
        }

        // Never trust arbitrary unauthenticated client input.projectId on admin-session audit records
        const pid =
          (typeof ctx?.runtimeProjectId === 'string' && ctx.runtimeProjectId.trim()) ||
          defaultProjectId ||
          null;

        try {
          const session = await authPort.createAdminSession(req, input);
          await auditPort.record({
            projectId: pid,
            actor: { username: 'admin', isAdmin: true, authMode: 'standalone_admin' },
            action: 'ASK_AI_ADMIN_SESSION_CREATED',
            result: 'SUCCESS',
            detail: 'Standalone Ask AI admin session unlocked.',
            metadata: { expiresAtMs: session.expiresAtMs },
          });
          sendJson(res, 200, {
            ok: true,
            token: session.token,
            expiresAtMs: session.expiresAtMs,
          });
          return true;
        } catch (err) {
          await auditPort
            .record({
              projectId: pid,
              actor: { username: 'anonymous', isAdmin: false, authMode: 'standalone_readonly' },
              action: 'ASK_AI_ADMIN_SESSION_DENIED',
              result: 'DENIED',
              detail: 'Invalid standalone Ask AI admin token/PIN.',
              metadata: {},
            })
            .catch(() => {});
          throw err;
        }
      }

      const actor = await authPort.resolveActor(req, { route, method, ctx });
      resolvedActor = actor;

      // When mod_auth is active, unauthenticated requests are rejected on ALL routes.
      if (actor?.authMode === 'mod_auth' && actor.authenticated !== true) {
        throw new AskAiError('AUTH_REQUIRED', 'Sign in to access Ask AI.', 401);
      }

      const projectId = resolveAndAuthorizeProjectId(input, parsedUrl, ctx, actor);
      resolvedProjectId = projectId;

      // GET /status
      if (route === 'status' && method === 'GET') {
        const status = await getAskAiStatus({
          dataPort,
          projectId,
          actor,
          allowLocalProvider,
          configuredDbEngine,
          pgUnavailable,
        });
        sendJson(res, 200, { ok: true, projectId, ...status });
        return true;
      }

      // POST /settings (Admin-only, blocked during cleanup)
      if (route === 'settings' && method === 'POST') {
        assertNotCleaning();
        const result = await saveSettings({
          dataPort,
          auditPort,
          projectId,
          actor,
          input,
          allowLocalProvider,
        });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // GET/POST /knowledge
      if (route === 'knowledge') {
        if (method === 'GET') {
          const result = await listTagKnowledge({
            dataPort,
            projectId,
            actor,
            query: {
              search: parsedUrl.searchParams.get('search') || undefined,
              limit: parsedUrl.searchParams.get('limit') || undefined,
              offset: parsedUrl.searchParams.get('offset') || undefined,
            },
          });
          sendJson(res, 200, { ok: true, projectId, ...result });
          return true;
        }
        assertNotCleaning();
        const result = await saveTagKnowledge({
          dataPort,
          auditPort,
          projectId,
          actor,
          input,
        });
        sendJson(res, 200, { ok: true, projectId, ...result });
        return true;
      }

      // GET /conversations
      if (route === 'conversations' && method === 'GET') {
        const result = await listConversations({
          dataPort,
          projectId,
          actor,
          limit: parsedUrl.searchParams.get('limit') || undefined,
        });
        sendJson(res, 200, { ok: true, projectId, ...result });
        return true;
      }

      // GET /messages
      if (route === 'messages' && method === 'GET') {
        const conversationId =
          parsedUrl.searchParams.get('id') || parsedUrl.searchParams.get('conversationId');
        const result = await getMessages({
          dataPort,
          projectId,
          actor,
          conversationId,
          limit: parsedUrl.searchParams.get('limit') || undefined,
        });
        sendJson(res, 200, { ok: true, projectId, ...result });
        return true;
      }

      // POST /clean (Admin-only, confirm===true, atomic cleaningInProgress lock!)
      if (route === 'clean' && method === 'POST') {
        // Verify admin auth BEFORE touching cleanup lock
        if (!actor || actor.authenticated !== true) {
          throw new AskAiError('ADMIN_AUTH_REQUIRED', 'Administrator authentication is required to clean runtime data.', 401);
        }
        if (actor.isAdmin !== true) {
          throw new AskAiError('ADMIN_REQUIRED', 'Only an administrator can clean Ask AI runtime data.', 403);
        }
        // H7: Atomic exclusive lock — blocks concurrent clean, chat, settings, test, models, knowledge
        if (cleaningInProgress || activeGlobal > 0) {
          throw new AskAiError(
            'BUSY',
            'Wait for active Ask AI requests or cleanup to finish before cleaning runtime data.',
            429,
          );
        }
        cleaningInProgress = true;
        acquiredCleanLock = true;

        const result = await cleanRuntimeData({
          dataPort,
          secretPort,
          authPort,
          auditPort,
          projectId,
          actor,
          input,
          hasActiveRequests: () => activeGlobal > 0,
        });
        sendJson(res, 200, { ok: true, projectId, ...result });
        return true;
      }

      // Expensive LLM-backed routes: POST /models, POST /test, POST /chat
      if ((route === 'models' || route === 'test' || route === 'chat') && method === 'POST') {
        assertNotCleaning();

        if (route === 'models' || route === 'test') {
          if (!actor || actor.authenticated !== true) {
            throw new AskAiError(
              'ADMIN_AUTH_REQUIRED',
              'Administrator authentication is required for this endpoint.',
              401,
            );
          }
          if (actor.isAdmin !== true) {
            throw new AskAiError(
              'ADMIN_REQUIRED',
              'Only an administrator can access this endpoint.',
              403,
            );
          }
        }

        // H1: Strictly use server-verified identity or socket remoteAddress — NEVER client headers!
        const actorKey = String(actor?.rateKey || req?.socket?.remoteAddress || 'loopback');
        const rl = expensiveRateLimiter.checkAndRecord(actorKey);
        if (!rl.allowed) {
          sendJson(
            res,
            429,
            {
              ok: false,
              code: 'RATE_LIMITED',
              error: 'Rate limit exceeded for Ask AI requests. Please retry shortly.',
            },
            { 'Retry-After': rl.retryAfterSec },
          );
          return true;
        }

        acquireSlot(actorKey);
        slotActorKey = actorKey;

        controller = new AbortController();
        closeListener = () => controller?.abort();
        res.once?.('close', closeListener);

        if (route === 'models') {
          const result = await loadModels({
            dataPort,
            modelPort,
            auditPort,
            projectId,
            actor,
            input,
            allowLocalProvider,
            signal: controller.signal,
          });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (route === 'test') {
          const result = await testSavedConnection({
            dataPort,
            modelPort,
            auditPort,
            projectId,
            actor,
            signal: controller.signal,
          });
          sendJson(res, 200, { ok: !result.staleRaceSkipped, ...result });
          return true;
        }

        const result = await answerQuestion({
          dataPort,
          modelPort,
          auditPort,
          projectId,
          actor,
          input,
          signal: controller.signal,
        });
        sendJson(res, 200, { ok: true, projectId, ...result });
        return true;
      }

      throw new AskAiError('NOT_FOUND', `Unknown Ask AI route: /${route}`, 404);
    } catch (error) {
      const pub = publicError(error);
      // L3: Audit failed/denied chat queries with safe error code (never secrets!)
      if (route === 'chat' && method === 'POST') {
        const isDenied = pub.status === 401 || pub.status === 403;
        await auditPort
          .record({
            projectId: resolvedProjectId || defaultProjectId || ctx?.runtimeProjectId || null,
            actor: resolvedActor || { username: 'anonymous', isAdmin: false },
            action: isDenied ? 'ASK_AI_CHAT_DENIED' : 'ASK_AI_CHAT_FAILED',
            result: isDenied ? 'DENIED' : 'FAILURE',
            detail: pub.message,
            metadata: { errorCode: pub.code, status: pub.status },
          })
          .catch(() => {});
      }

      sendJson(res, pub.status, {
        ok: false,
        code: pub.code,
        error: pub.message,
      });
      return true;
    } finally {
      if (closeListener && typeof res?.off === 'function') {
        res.off('close', closeListener);
      }
      if (slotActorKey !== null) {
        releaseSlot(slotActorKey);
      }
      if (acquiredCleanLock) {
        cleaningInProgress = false;
      }
    }
  };
}
