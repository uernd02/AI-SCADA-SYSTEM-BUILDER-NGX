// Hardened HTTP Transport for Phase 5.2, 5.3 & 5.4:
//   - GET  /api/runtime-license/tag-quota/summary       (Authenticated session + rate limit)
//   - GET  /api/runtime-license/tag-quota/catalog       (Admin/Engineer RBAC + per-device RBAC + rate limit)
//   - POST /api/runtime-license/tag-quota/preview       (Admin/Engineer + per-device RBAC + Same-Origin CSRF + JSON + rate limit)
//   - POST /api/runtime-license/tag-quota/commit        (Admin/Engineer + per-device RBAC + Same-Origin CSRF + JSON + confirmPermanentCommit + rate limit)
//   - GET  /api/runtime-license/feature-builder/state   (Admin/Engineer RBAC + rate limit)
//   - POST /api/runtime-license/feature-builder/apply   (Admin/Engineer + Same-Origin CSRF + JSON + rate limit)

import { DEFAULTS } from '../domain/constants.mjs';

const MAX_RATE_BUCKETS = 2048;

function createBoundedRateLimiter(maxPerWindow, windowMs) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      if (buckets.size >= MAX_RATE_BUCKETS) {
        for (const [k, b] of buckets.entries()) {
          if (now - b.windowStart >= windowMs) buckets.delete(k);
        }
        while (buckets.size >= MAX_RATE_BUCKETS) {
          buckets.delete(buckets.keys().next().value);
        }
      }
      bucket = { windowStart: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxPerWindow) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.windowStart + windowMs - now) / 1000));
      return { ok: false, retryAfterSec };
    }
    return { ok: true };
  };
}

function isCanonicalEngineerOrAdmin(user) {
  if (!user || typeof user !== 'object') return false;
  if (user.is_admin === true || user.is_admin === 1 || user.isAdmin === true) return true;
  const role = String(user.roleName || user.role || '').trim().toLowerCase();
  return role === 'engineer' || role === 'admin' || role === 'administrator';
}

export function createTagExpansionHttpHandler({
  tagExpansionService,
  licenseService,
  canUserAccessDevice = null,
}) {
  if (!tagExpansionService) throw new Error('createTagExpansionHttpHandler requires tagExpansionService.');
  if (!licenseService) throw new Error('createTagExpansionHttpHandler requires licenseService.');

  const checkReadRate = createBoundedRateLimiter(120, 60 * 1000);
  const checkCommitRate = createBoundedRateLimiter(20, 5 * 60 * 1000);
  const checkFeatureApplyRate = createBoundedRateLimiter(30, 5 * 60 * 1000);

  function resolveDeviceAccessPredicate(user) {
    if (!user || user.is_admin === true || user.is_admin === 1 || user.isAdmin === true) {
      return null; // Admins have full access to all project devices
    }
    if (typeof canUserAccessDevice === 'function') {
      return (deviceId) => Boolean(canUserAccessDevice(user, deviceId));
    }
    if (Array.isArray(user.devices)) {
      const allowed = new Set(user.devices.map((d) => String(d || '').trim()).filter(Boolean));
      return (deviceId) => allowed.has(String(deviceId || '').trim());
    }
    return null;
  }

  function rejectRateLimited(res, rate, label) {
    return {
      status: 429,
      payload: {
        ok: false,
        code: 'RATE_LIMIT_EXCEEDED',
        error: `Too many ${label} requests. Retry in ${rate.retryAfterSec}s.`,
        retryAfterSec: rate.retryAfterSec,
      },
      headers: { 'Retry-After': String(rate.retryAfterSec) },
    };
  }

  async function handleHttp(
    req,
    res,
    subPath,
    _url,
    {
      clientIp = 'unknown',
      checkSameOriginCsrf,
      checkJsonContentType,
      readRawBody,
      requireAdminOrEngineerIfRunning,
      resolveCurrentSession,
      isEngineerOrAdminUser = isCanonicalEngineerOrAdmin,
      sendJson,
    }
  ) {
    const method = (req.method || 'GET').toUpperCase();

    if (!licenseService.isRuntimeAllowedToStart()) {
      sendJson(res, 403, {
        ok: false,
        code: 'LICENSE_ACTIVATION_REQUIRED',
        error: 'SCADA runtime must be activated before managing tag quotas or standalone features.',
      });
      return true;
    }

    // 1. GET /api/runtime-license/tag-quota/summary (any authenticated session; full audit details for Admin/Engineer)
    if (subPath === '/tag-quota/summary') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const session = await resolveCurrentSession(req);
      if (!session?.authenticated || !session?.user) {
        sendJson(res, 401, { ok: false, code: 'UNAUTHORIZED', error: 'Authentication required.' });
        return true;
      }
      const rKey = `${clientIp}:${session.user.id || session.user.username}:summary`;
      const rate = checkReadRate(rKey);
      if (!rate.ok) {
        const rl = rejectRateLimited(res, rate, 'quota summary');
        sendJson(res, rl.status, rl.payload, rl.headers);
        return true;
      }
      const summary = tagExpansionService.getQuotaSummary();
      const isEngOrAdmin = isEngineerOrAdminUser(session.user);
      if (!isEngOrAdmin) {
        sendJson(res, 200, {
          ok: true,
          projectId: summary.projectId,
          enforced: summary.enforced,
          verifiedTagQuota: summary.verifiedTagQuota,
          committedCount: summary.committedCount,
          remainingSlots: summary.remainingSlots,
          capReached: summary.capReached,
          tamperDetected: summary.tamperDetected,
        });
        return true;
      }
      sendJson(res, 200, summary);
      return true;
    }

    // 2. GET /api/runtime-license/tag-quota/catalog (Admin/Engineer ONLY + per-device RBAC)
    if (subPath === '/tag-quota/catalog') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const authRes = await requireAdminOrEngineerIfRunning(req, res);
      if (!authRes.ok) return true;
      const rKey = `${clientIp}:${authRes.user?.id || authRes.user?.username || 'anon'}:catalog`;
      const rate = checkReadRate(rKey);
      if (!rate.ok) {
        const rl = rejectRateLimited(res, rate, 'tag catalog');
        sendJson(res, rl.status, rl.payload, rl.headers);
        return true;
      }
      const canAccessDevice = resolveDeviceAccessPredicate(authRes.user);
      sendJson(res, 200, tagExpansionService.getMultiDeviceCatalog({ canAccessDevice }));
      return true;
    }

    // 3. GET /api/runtime-license/feature-builder/state (Admin/Engineer ONLY)
    if (subPath === '/feature-builder/state') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const authRes = await requireAdminOrEngineerIfRunning(req, res);
      if (!authRes.ok) return true;
      const rKey = `${clientIp}:${authRes.user?.id || authRes.user?.username || 'anon'}:fb-state`;
      const rate = checkReadRate(rKey);
      if (!rate.ok) {
        const rl = rejectRateLimited(res, rate, 'feature builder state');
        sendJson(res, rl.status, rl.payload, rl.headers);
        return true;
      }
      sendJson(res, 200, tagExpansionService.getStandaloneFeatureBuilderState());
      return true;
    }

    // Mutating routes: strict CSRF + application/json + Admin/Engineer RBAC + per-device RBAC + rate limiting!
    if (
      subPath === '/tag-quota/preview' ||
      subPath === '/tag-quota/commit' ||
      subPath === '/feature-builder/apply'
    ) {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const csrf = checkSameOriginCsrf(req);
      if (!csrf.ok) {
        sendJson(res, 403, { ok: false, code: csrf.code, error: csrf.error });
        return true;
      }
      const ct = checkJsonContentType(req);
      if (!ct.ok) {
        sendJson(res, 415, { ok: false, code: ct.code, error: ct.error });
        return true;
      }
      const authRes = await requireAdminOrEngineerIfRunning(req, res);
      if (!authRes.ok) return true;

      const userKey = `${clientIp}:${authRes.user?.id || authRes.user?.username || 'anon'}`;
      if (subPath === '/tag-quota/preview') {
        const rate = checkReadRate(`${userKey}:preview`);
        if (!rate.ok) {
          const rl = rejectRateLimited(res, rate, 'tag preview');
          sendJson(res, rl.status, rl.payload, rl.headers);
          return true;
        }
      } else if (subPath === '/tag-quota/commit') {
        const rate = checkCommitRate(`${userKey}:commit`);
        if (!rate.ok) {
          const rl = rejectRateLimited(res, rate, 'tag commit');
          sendJson(res, rl.status, rl.payload, rl.headers);
          return true;
        }
      } else if (subPath === '/feature-builder/apply') {
        const rate = checkFeatureApplyRate(`${userKey}:fb-apply`);
        if (!rate.ok) {
          const rl = rejectRateLimited(res, rate, 'feature builder apply');
          sendJson(res, rl.status, rl.payload, rl.headers);
          return true;
        }
      }

      const rawBody = await readRawBody(req, DEFAULTS.MAX_BODY_BYTES);
      let body;
      try {
        body = rawBody.trim() ? JSON.parse(rawBody) : {};
      } catch {
        sendJson(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Invalid JSON request body.' });
        return true;
      }

      const actor = String(authRes.user?.username || authRes.user?.id || 'engineer').trim().slice(0, 120);
      const canAccessDevice = resolveDeviceAccessPredicate(authRes.user);

      if (subPath === '/tag-quota/preview') {
        const result = tagExpansionService.previewMultiDeviceDraft(body, { canAccessDevice });
        sendJson(res, 200, result);
        return true;
      }
      if (subPath === '/tag-quota/commit') {
        const result = await tagExpansionService.commitMultiDeviceDraft(body, { actor, canAccessDevice });
        sendJson(res, 200, result);
        return true;
      }
      if (subPath === '/feature-builder/apply') {
        const result = await tagExpansionService.applyStandaloneFeatureBuilder(body, { actor });
        sendJson(res, 200, result);
        return true;
      }
    }

    return false;
  }

  return Object.freeze({ handleHttp });
}
