// MERGE AI SCADA — Native Multi-Node HMI Failover Client & Persistent WinCC Status Widget
// Self-contained browser ES module: ZERO /js/store.js imports, ZERO external deps, ZERO emojis.
// Generalized for arbitrary N >= 2 cluster nodes with Command-in-Flight Safety & Strict Origin Allowlisting.

const HEALTH_PATH = '/api/modules/redundancy/health';
const AUTH_LOGIN_PATH = '/api/modules/rbac-admin/auth/login';
const AUTH_SESSION_PATH = '/api/modules/rbac-admin/auth/session';
const AUTH_LOGOUT_PATH = '/api/modules/rbac-admin/auth/logout';
const PROJECT_SESSION_HEADER = 'X-Project-Session';
const FAILOVER_HTTP_STATUSES = new Set([502, 503, 504]);
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD']);
const READ_ONLY_STANDBY_PREFIXES = Object.freeze([
  '/api/modules/historian/',
  '/api/modules/trends/',
  '/api/modules/reports/',
]);

/**
 * Strictly parse an http/https origin without embedded credentials.
 *
 * @param {string | null | undefined} rawUrl
 * @returns {string | null}
 */
export function normalizeOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  if (/^https?:\/\/[^/]*@/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function stripQueryString(apiPath) {
  const qIdx = apiPath.indexOf('?');
  return qIdx === -1 ? apiPath : apiPath.slice(0, qIdx);
}

function isRequestLike(input) {
  return Boolean(
    input &&
    typeof input === 'object' &&
    !(input instanceof URL) &&
    typeof input.url === 'string'
  );
}

function normalizeMethod(input, init) {
  if (init && typeof init.method === 'string' && init.method.trim()) {
    return init.method.trim().toUpperCase();
  }
  if (isRequestLike(input) && typeof input.method === 'string' && input.method.trim()) {
    return input.method.trim().toUpperCase();
  }
  return 'GET';
}

/**
 * Extract relative `/api/...` path + query string from string, URL, or Request inputs.
 * Rejects protocol-relative URLs and cross-origin absolute URLs.
 *
 * @param {string | URL | Request} input
 * @param {string} [localOrigin]
 * @returns {string | null}
 */
export function extractRelativeApiPath(input, localOrigin = '') {
  if (typeof input === 'string') {
    if (input.startsWith('/api/') && !input.startsWith('//')) {
      return input;
    }
    if (localOrigin && (input.startsWith('http://') || input.startsWith('https://'))) {
      try {
        const parsed = new URL(input);
        if (parsed.origin === localOrigin && parsed.pathname.startsWith('/api/')) {
          return `${parsed.pathname}${parsed.search}`;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  if (input instanceof URL) {
    if (localOrigin && input.origin === localOrigin && input.pathname.startsWith('/api/')) {
      return `${input.pathname}${input.search}`;
    }
    return null;
  }

  if (isRequestLike(input)) {
    try {
      const parsed = new URL(input.url, localOrigin || undefined);
      if (localOrigin && parsed.origin === localOrigin && parsed.pathname.startsWith('/api/')) {
        return `${parsed.pathname}${parsed.search}`;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function buildHeadersWithSession(existingHeaders, sessionToken) {
  if (!sessionToken) return existingHeaders;
  const out = {};
  let hasSessionHeader = false;
  if (existingHeaders) {
    if (typeof Headers === 'function' && existingHeaders instanceof Headers) {
      existingHeaders.forEach((v, k) => {
        out[k] = v;
        if (k.toLowerCase() === 'x-project-session') hasSessionHeader = true;
      });
    } else if (Array.isArray(existingHeaders)) {
      for (const pair of existingHeaders) {
        if (Array.isArray(pair) && pair.length >= 2) {
          const k = String(pair[0]);
          out[k] = String(pair[1]);
          if (k.toLowerCase() === 'x-project-session') hasSessionHeader = true;
        }
      }
    } else if (typeof existingHeaders === 'object') {
      for (const [k, v] of Object.entries(existingHeaders)) {
        out[k] = v;
        if (k.toLowerCase() === 'x-project-session') hasSessionHeader = true;
      }
    }
  }
  if (!hasSessionHeader) {
    out[PROJECT_SESSION_HEADER] = sessionToken;
  }
  return out;
}

function extractRequestBaseInit(input, init) {
  if (!isRequestLike(input)) {
    return init && typeof init === 'object' ? { ...init } : undefined;
  }
  const method = normalizeMethod(input, init);
  const base = { method };
  if (input.headers) {
    const hdrObj = {};
    if (typeof Headers === 'function' && input.headers instanceof Headers) {
      input.headers.forEach((v, k) => {
        hdrObj[k] = v;
      });
    } else if (typeof input.headers === 'object') {
      Object.assign(hdrObj, input.headers);
    }
    if (Object.keys(hdrObj).length > 0) base.headers = hdrObj;
  }
  if (input.signal) base.signal = input.signal;
  if (input.cache) base.cache = input.cache;
  if (input.credentials) base.credentials = input.credentials;
  if (input.redirect) base.redirect = input.redirect;
  if (input.referrer) base.referrer = input.referrer;
  if (!IDEMPOTENT_METHODS.has(method) && input.body !== undefined && input.body !== null) {
    base.body = input.body;
  }
  if (init && typeof init === 'object') {
    Object.assign(base, init);
  }
  return base;
}

function buildRequestInit(input, init, targetOrigin, localOrigin, sessionToken = '') {
  const base = extractRequestBaseInit(input, init);
  const isCrossOrigin = Boolean(localOrigin && targetOrigin && targetOrigin !== localOrigin);
  if (isCrossOrigin) {
    const next = {
      ...(base || {}),
      credentials: 'include',
    };
    if (sessionToken) {
      next.headers = buildHeadersWithSession(next.headers, sessionToken);
    }
    return next;
  }
  return base;
}

async function safeReadJson(res) {
  if (!res || typeof res !== 'object') return null;
  try {
    const target = typeof res.clone === 'function' ? res.clone() : res;
    if (typeof target?.json === 'function') {
      return await target.json();
    }
  } catch {
    // Non-JSON or unreadable body
  }
  return null;
}

function normalizeNodeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const origin = normalizeOrigin(raw.baseUrl || raw.origin || '');
  if (!origin) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : origin;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const status = typeof raw.status === 'string' && raw.status.trim()
    ? raw.status.trim().toUpperCase()
    : (typeof raw.state === 'string' && raw.state.trim() ? raw.state.trim().toUpperCase() : 'UNKNOWN');
  const role = typeof raw.role === 'string' && raw.role.trim()
    ? raw.role.trim().toLowerCase()
    : (status === 'ACTIVE_LEADER' ? 'leader' : 'standby');
  const reachable = raw.reachable !== undefined
    ? Boolean(raw.reachable)
    : (status !== 'OFFLINE' && status !== 'UNREACHABLE');
  return {
    id,
    name,
    baseUrl: origin,
    origin,
    status,
    role,
    reachable,
  };
}

function isReadOnlyStandbyPath(apiPath) {
  for (const prefix of READ_ONLY_STANDBY_PREFIXES) {
    if (apiPath.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Pure, testable N-node HMI failover & read-only load-balancing controller.
 *
 * @param {{
 *   initialOrigin?: string,
 *   fetchImpl?: typeof fetch,
 *   nodes?: Array<{ id?: string, name?: string, baseUrl?: string, status?: string, state?: string, role?: string, reachable?: boolean }>,
 *   routeReadOnlyToStandby?: boolean,
 *   probeTimeoutMs?: number,
 *   autoNavigateOnCrossOriginAuthLoss?: boolean,
 *   navigateImpl?: ((url: string) => void) | null,
 *   onSwitch?: ((info: { fromOrigin: string, toOrigin: string, leaderNodeId: string | null, epoch: number | null, reason: string }) => void) | null,
 *   onAuthLoss?: ((info: { fromOrigin: string, toOrigin: string, apiPath: string, targetUrl: string }) => void) | null,
 *   onStateChange?: ((state: Record<string, any>) => void) | null,
 * }} [options]
 */
export function createFailoverController({
  initialOrigin = '',
  fetchImpl = null,
  nodes = [],
  routeReadOnlyToStandby = false,
  probeTimeoutMs = 1800,
  autoNavigateOnCrossOriginAuthLoss = false,
  navigateImpl = null,
  onSwitch = null,
  onAuthLoss = null,
  onStateChange = null,
} = {}) {
  const resolvedFetch = typeof fetchImpl === 'function'
    ? fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!resolvedFetch) {
    throw new Error('createFailoverController requires a fetch implementation.');
  }

  const localOrigin = normalizeOrigin(
    initialOrigin || (typeof window !== 'undefined' && window.location ? window.location.origin : '')
  ) || '';

  let activeOrigin = localOrigin;
  let readOnlyStandbyEnabled = Boolean(routeReadOnlyToStandby);
  const safeProbeTimeoutMs = Number.isFinite(Number(probeTimeoutMs)) && Number(probeTimeoutMs) >= 100
    ? Math.trunc(Number(probeTimeoutMs))
    : 1800;

  /** @type {Map<string, { id: string, name: string, baseUrl: string, origin: string, status: string, role: string, reachable: boolean }>} */
  const knownNodesByOrigin = new Map();
  let standbyRrIndex = 0;
  let lastHealth = null;
  let inFlightProbe = null;
  // Volatile in-memory session token ONLY — NEVER persisted to localStorage/sessionStorage
  let sessionToken = '';
  let authLossTriggeredOrigin = '';

  function upsertNodes(nodeList) {
    if (!Array.isArray(nodeList)) return;
    for (const raw of nodeList) {
      const normalized = normalizeNodeEntry(raw);
      if (!normalized) continue;
      const prev = knownNodesByOrigin.get(normalized.origin);
      knownNodesByOrigin.set(normalized.origin, prev ? { ...prev, ...normalized } : normalized);
    }
  }

  upsertNodes(nodes);

  function getKnownNodes() {
    return [...knownNodesByOrigin.values()].map((n) => ({
      id: n.id,
      name: n.name,
      baseUrl: n.baseUrl,
      status: n.status,
      role: n.role,
      reachable: n.reachable,
    }));
  }

  function isAllowedClusterOrigin(candidateOrigin) {
    const norm = normalizeOrigin(candidateOrigin);
    if (!norm) return false;
    return knownNodesByOrigin.has(norm);
  }

  function getState() {
    return {
      localOrigin,
      activeOrigin,
      routeReadOnlyToStandby: readOnlyStandbyEnabled,
      hasSessionToken: Boolean(sessionToken),
      knownNodes: getKnownNodes(),
      lastHealth: lastHealth ? { ...lastHealth } : null,
    };
  }

  function emitStateChange() {
    if (typeof onStateChange === 'function') {
      try {
        onStateChange(getState());
      } catch {
        // Isolate observer callback errors
      }
    }
  }

  function switchActiveOrigin(nextOrigin, { leaderNodeId = null, epoch = null, reason = 'failover' } = {}) {
    const normNext = normalizeOrigin(nextOrigin);
    if (!normNext || normNext === activeOrigin) return false;
    const fromOrigin = activeOrigin;
    activeOrigin = normNext;
    authLossTriggeredOrigin = '';
    if (typeof onSwitch === 'function') {
      try {
        onSwitch({
          fromOrigin,
          toOrigin: activeOrigin,
          leaderNodeId,
          epoch,
          reason,
        });
      } catch {
        // Isolate switch callback errors
      }
    }
    emitStateChange();
    return true;
  }

  async function inspectAuthResponse(apiPath, res) {
    const pathname = stripQueryString(apiPath);
    if (pathname === AUTH_LOGOUT_PATH) {
      sessionToken = '';
      authLossTriggeredOrigin = '';
      return;
    }
    if (pathname !== AUTH_LOGIN_PATH && pathname !== AUTH_SESSION_PATH) {
      return;
    }
    if (!res) return;
    if (res.status === 401 || res.status === 403) {
      sessionToken = '';
      return;
    }
    if (!res.ok) return;
    const body = await safeReadJson(res);
    if (!body || typeof body !== 'object') return;
    if (typeof body.sessionToken === 'string' && body.sessionToken.trim()) {
      sessionToken = body.sessionToken.trim();
      authLossTriggeredOrigin = '';
    } else if (body.authenticated === false) {
      sessionToken = '';
    }
  }

  function buildVerifiedNavigationUrl(targetOrigin) {
    const normTarget = normalizeOrigin(targetOrigin);
    if (!normTarget || !isAllowedClusterOrigin(normTarget)) return null;
    const pathname = typeof window !== 'undefined' && window.location && typeof window.location.pathname === 'string'
      ? (window.location.pathname.startsWith('/') ? window.location.pathname : `/${window.location.pathname}`)
      : '/';
    const search = typeof window !== 'undefined' && window.location && typeof window.location.search === 'string'
      ? window.location.search
      : '';
    return `${normTarget}${pathname}${search}`;
  }

  function handleCrossOriginAuthLoss(apiPath, targetOrigin, res) {
    if (!res || res.status !== 401) return;
    if (!localOrigin || !targetOrigin || targetOrigin === localOrigin) return;
    const pathname = stripQueryString(apiPath);
    if (pathname === AUTH_LOGIN_PATH || pathname === AUTH_LOGOUT_PATH || pathname === HEALTH_PATH) {
      return;
    }
    const targetUrl = buildVerifiedNavigationUrl(targetOrigin);
    if (!targetUrl) return;
    if (authLossTriggeredOrigin === targetOrigin) return;
    authLossTriggeredOrigin = targetOrigin;

    const detail = {
      fromOrigin: localOrigin,
      toOrigin: targetOrigin,
      apiPath,
      targetUrl,
    };
    if (typeof onAuthLoss === 'function') {
      try {
        onAuthLoss(detail);
      } catch {
        // Isolate callback errors
      }
    }
    if (autoNavigateOnCrossOriginAuthLoss) {
      const nav = typeof navigateImpl === 'function'
        ? navigateImpl
        : (typeof window !== 'undefined' && window.location && typeof window.location.assign === 'function'
            ? (u) => window.location.assign(u)
            : null);
      if (nav) {
        try {
          nav(targetUrl);
        } catch {
          // Ignore navigation errors
        }
      }
    }
  }

  function applyHealthSnapshot(health, sourceOrigin) {
    if (!health || typeof health !== 'object') return;
    lastHealth = { ...health, _origin: sourceOrigin || activeOrigin };
    if (typeof health.routeReadOnlyToStandby === 'boolean') {
      readOnlyStandbyEnabled = health.routeReadOnlyToStandby;
    }
    if (Array.isArray(health.nodes) && health.nodes.length > 0) {
      upsertNodes(health.nodes);
    }
    const normSrc = normalizeOrigin(sourceOrigin);
    if (normSrc) {
      const existing = knownNodesByOrigin.get(normSrc);
      const selfStatus = typeof health.state === 'string' ? health.state.toUpperCase() : (existing?.status || 'UNKNOWN');
      const selfId = typeof health.nodeId === 'string' && health.nodeId.trim()
        ? health.nodeId.trim()
        : (existing?.id || normSrc);
      const selfRole = health.leaderNodeId && health.leaderNodeId === selfId
        ? 'leader'
        : (selfStatus === 'ACTIVE_LEADER' ? 'leader' : 'standby');
      if (existing || health.enabled === true) {
        knownNodesByOrigin.set(normSrc, {
          id: selfId,
          name: existing?.name || selfId,
          baseUrl: normSrc,
          origin: normSrc,
          status: selfStatus,
          role: selfRole,
          reachable: true,
        });
      }
    }
    emitStateChange();
  }

  async function probeSingleOrigin(origin) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          try {
            controller.abort();
          } catch {}
        }, safeProbeTimeoutMs)
      : null;

    try {
      const init = {
        method: 'GET',
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
        ...(localOrigin && origin !== localOrigin ? { credentials: 'include' } : {}),
      };
      const res = await resolvedFetch(`${origin}${HEALTH_PATH}`, init);
      if (!res || !res.ok) {
        return { origin, ok: false, status: res?.status || 0, health: null };
      }
      const health = await safeReadJson(res);
      if (!health || typeof health !== 'object' || health.ok === false) {
        return { origin, ok: false, status: res.status, health: null };
      }
      return { origin, ok: true, status: res.status, health };
    } catch {
      return { origin, ok: false, status: 0, health: null };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Probe `/api/modules/redundancy/health` across all N known node origins in parallel
   * and switch `activeOrigin` to the live ACTIVE_LEADER with the highest epoch.
   */
  async function probeForLeader({ reason = 'failover' } = {}) {
    if (inFlightProbe) return inFlightProbe;

    inFlightProbe = (async () => {
      const originsToProbe = new Set();
      for (const origin of knownNodesByOrigin.keys()) {
        originsToProbe.add(origin);
      }
      if (activeOrigin) originsToProbe.add(activeOrigin);
      if (localOrigin) originsToProbe.add(localOrigin);

      const candidateOrigins = [...originsToProbe].filter(Boolean);
      if (candidateOrigins.length === 0) {
        return { found: false, leaderOrigin: null, health: null };
      }

      const settled = await Promise.all(candidateOrigins.map((origin) => probeSingleOrigin(origin)));

      const activeLeaders = [];
      let bestReachable = null;

      for (const item of settled) {
        if (!item.ok || !item.health) {
          const prev = knownNodesByOrigin.get(item.origin);
          if (prev) {
            knownNodesByOrigin.set(item.origin, { ...prev, reachable: false, status: 'OFFLINE' });
          }
          continue;
        }

        applyHealthSnapshot(item.health, item.origin);
        if (!bestReachable) bestReachable = item;

        const st = String(item.health.state || '').toUpperCase();
        if (st === 'ACTIVE_LEADER' || (item.health.enabled === false && st === 'STANDALONE')) {
          activeLeaders.push(item);
        }
      }

      if (activeLeaders.length > 0) {
        activeLeaders.sort((a, b) => Number(b.health?.epoch || 0) - Number(a.health?.epoch || 0));
        const winner = activeLeaders[0];
        applyHealthSnapshot(winner.health, winner.origin);
        switchActiveOrigin(winner.origin, {
          leaderNodeId: winner.health.leaderNodeId || winner.health.nodeId || null,
          epoch: Number.isFinite(Number(winner.health.epoch)) ? Number(winner.health.epoch) : null,
          reason,
        });
        return {
          found: true,
          leaderOrigin: winner.origin,
          health: winner.health,
        };
      }

      emitStateChange();
      return {
        found: false,
        leaderOrigin: null,
        health: bestReachable?.health || null,
      };
    })();

    try {
      return await inFlightProbe;
    } finally {
      inFlightProbe = null;
    }
  }

  /**
   * Poll active leader health; auto-discovers peer nodes and seamlessly fails over
   * if the current activeOrigin is unreachable or stepped down.
   */
  async function pollHealth() {
    const target = activeOrigin || localOrigin;
    if (!target) return null;

    const probe = await probeSingleOrigin(target);
    if (probe.ok && probe.health) {
      applyHealthSnapshot(probe.health, target);

      // If cluster is active and this node is not the leader, follow the live leader if reachable
      if (
        probe.health.enabled === true &&
        String(probe.health.state || '').toUpperCase() !== 'ACTIVE_LEADER' &&
        probe.health.leaderNodeId
      ) {
        const leaderEntry = [...knownNodesByOrigin.values()].find(
          (n) => n.id === probe.health.leaderNodeId && n.origin !== activeOrigin
        );
        if (leaderEntry) {
          const leaderCheck = await probeSingleOrigin(leaderEntry.origin);
          if (
            leaderCheck.ok &&
            leaderCheck.health &&
            String(leaderCheck.health.state || '').toUpperCase() === 'ACTIVE_LEADER'
          ) {
            applyHealthSnapshot(leaderCheck.health, leaderEntry.origin);
            switchActiveOrigin(leaderEntry.origin, {
              leaderNodeId: leaderCheck.health.leaderNodeId || leaderCheck.health.nodeId || leaderEntry.id,
              epoch: Number.isFinite(Number(leaderCheck.health.epoch)) ? Number(leaderCheck.health.epoch) : null,
              reason: 'leader-discovery',
            });
            return leaderCheck.health;
          }
        }
      }
      return probe.health;
    }

    // Active origin failed health poll — sweep all N known nodes for the live leader
    const failover = await probeForLeader({ reason: 'health-poll-failover' });
    return failover.health || lastHealth;
  }

  function pickHealthyStandbyOrigin() {
    const candidates = [...knownNodesByOrigin.values()].filter(
      (n) => n.origin && n.origin !== activeOrigin && n.status === 'STANDBY_READY' && n.reachable !== false
    );
    if (candidates.length === 0) return null;
    const chosen = candidates[standbyRrIndex % candidates.length];
    standbyRrIndex = (standbyRrIndex + 1) % 1000000;
    return chosen.origin;
  }

  /**
   * Failover-aware fetch wrapper.
   * - Intercepts relative `/api/...` paths (string, URL, and Request inputs targeting localOrigin).
   * - Captures volatile in-memory `sessionToken` on login/session and clears on logout.
   * - Attaches `X-Project-Session` + `credentials: 'include'` on cross-origin cluster peer requests.
   * - Routes eligible read-only analytics GETs to healthy STANDBY_READY nodes when enabled (with leader fallback).
   * - Auto-fails over & retries idempotent GET/HEAD on network error or 502/503/504.
   * - NEVER blindly retries timed-out/failed POST/PUT/PATCH/DELETE (Command-in-Flight Safety).
   * - Safely redirects ONCE on explicit HTTP 409 { code: 'REDUNDANCY_WRITE_FENCED', ownerBaseUrl } ONLY if ownerBaseUrl is in knownNodes.
   */
  async function wrappedFetch(input, init) {
    const apiPath = extractRelativeApiPath(input, localOrigin);
    if (!apiPath) {
      return resolvedFetch(input, init);
    }

    const method = normalizeMethod(input, init);
    const idempotent = IDEMPOTENT_METHODS.has(method);
    const pathname = stripQueryString(apiPath);

    // 1. Optional Read-Only Standby Load Balancing (round-robin across N healthy standby nodes)
    if (readOnlyStandbyEnabled && method === 'GET' && isReadOnlyStandbyPath(apiPath)) {
      const standbyOrigin = pickHealthyStandbyOrigin();
      if (standbyOrigin) {
        try {
          const standbyRes = await resolvedFetch(
            `${standbyOrigin}${apiPath}`,
            buildRequestInit(input, init, standbyOrigin, localOrigin, sessionToken)
          );
          if (standbyRes && standbyRes.status < 500 && standbyRes.status !== 401) {
            return standbyRes;
          }
        } catch {
          // Standby failed — fall back cleanly to active leader below
        }
      }
    }

    // 2. Primary execution against current activeOrigin
    const primaryOrigin = activeOrigin || localOrigin;
    const primaryUrl = primaryOrigin ? `${primaryOrigin}${apiPath}` : apiPath;

    let res = null;
    let networkErr = null;
    try {
      res = await resolvedFetch(
        primaryUrl,
        buildRequestInit(input, init, primaryOrigin, localOrigin, sessionToken)
      );
    } catch (err) {
      networkErr = err;
    } finally {
      if (pathname === AUTH_LOGOUT_PATH) {
        sessionToken = '';
        authLossTriggeredOrigin = '';
      }
    }

    // 3. Explicit HTTP 409 REDUNDANCY_WRITE_FENCED redirect (safe: standby fenced BEFORE PLC I/O)
    if (!networkErr && res && res.status === 409 && !idempotent) {
      const body = await safeReadJson(res);
      if (body && body.code === 'REDUNDANCY_WRITE_FENCED' && typeof body.ownerBaseUrl === 'string') {
        const ownerOrigin = normalizeOrigin(body.ownerBaseUrl);
        if (ownerOrigin && ownerOrigin !== primaryOrigin && isAllowedClusterOrigin(ownerOrigin)) {
          const redirectedRes = await resolvedFetch(
            `${ownerOrigin}${apiPath}`,
            buildRequestInit(input, init, ownerOrigin, localOrigin, sessionToken)
          );
          await inspectAuthResponse(apiPath, redirectedRes);
          handleCrossOriginAuthLoss(apiPath, ownerOrigin, redirectedRes);
          return redirectedRes;
        }
      }
      return res;
    }

    // 4. Network error / timeout / 502 / 503 / 504 -> probe cluster for live ACTIVE_LEADER
    const shouldFailover = Boolean(networkErr) || Boolean(res && FAILOVER_HTTP_STATUSES.has(res.status));
    if (!shouldFailover) {
      await inspectAuthResponse(apiPath, res);
      handleCrossOriginAuthLoss(apiPath, primaryOrigin, res);
      return res;
    }

    const prevOrigin = primaryOrigin;
    const probeResult = await probeForLeader({ reason: networkErr ? 'network-error' : `http-${res.status}` });

    // Command-in-Flight Safety: NEVER blindly retry non-idempotent POST/PUT/PATCH/DELETE after network drop/timeout/5xx!
    if (!idempotent) {
      if (networkErr) throw networkErr;
      return res;
    }

    // Idempotent GET/HEAD: retry ONCE against the discovered live leader
    if (probeResult.found && probeResult.leaderOrigin) {
      const retryOrigin = probeResult.leaderOrigin;
      if (retryOrigin !== prevOrigin || !networkErr) {
        const retryRes = await resolvedFetch(
          `${retryOrigin}${apiPath}`,
          buildRequestInit(input, init, retryOrigin, localOrigin, sessionToken)
        );
        await inspectAuthResponse(apiPath, retryRes);
        handleCrossOriginAuthLoss(apiPath, retryOrigin, retryRes);
        return retryRes;
      }
    }

    if (networkErr) throw networkErr;
    return res;
  }

  return {
    fetch: wrappedFetch,
    pollHealth,
    probeForLeader,
    getState,
    getActiveOrigin: () => activeOrigin,
    getKnownNodes,
    switchToOrigin: (targetOrigin, meta = {}) => {
      const norm = normalizeOrigin(targetOrigin);
      if (!norm) return false;
      if (norm !== localOrigin && !isAllowedClusterOrigin(norm)) return false;
      return switchActiveOrigin(norm, { reason: 'manual', ...meta });
    },
    setNodes: (list) => {
      knownNodesByOrigin.clear();
      upsertNodes(list);
      emitStateChange();
    },
    setRouteReadOnlyToStandby: (enabled) => {
      readOnlyStandbyEnabled = Boolean(enabled);
      emitStateChange();
    },
    isAllowedClusterOrigin,
  };
}

function injectFailoverStylesOnce() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('ngx-ha-failover-style')) return;
  const style = document.createElement('style');
  style.id = 'ngx-ha-failover-style';
  style.textContent = `
    #rtRedundancyPill[hidden],
    #rtRedundancyStatusSeg[hidden] {
      display: none !important;
    }
    #rtRedundancyPill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 20px;
      padding: 0 7px;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.02em;
      white-space: nowrap;
      border-radius: 1px;
    }
    #rtRedundancyPill.ha-tone-ok {
      background: #e8f5ec;
      border-color: #6bb282;
      color: #165c2e;
    }
    #rtRedundancyPill.ha-tone-warn {
      background: #fef6e4;
      border-color: #d9a036;
      color: #8a5305;
    }
    #rtRedundancyPill.ha-tone-info {
      background: #e8f3fb;
      border-color: #5b9bd5;
      color: #184e77;
    }
    #rtRedundancyPill.ha-tone-crit {
      background: #fceaea;
      border-color: #df8686;
      color: #b42323;
    }
    .ha-status-dot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .ha-status-dot.ok { background: #1f7a3e; }
    .ha-status-dot.warn { background: #d97706; }
    .ha-status-dot.info { background: #0284c7; }
    .ha-status-dot.crit { background: #c42b2b; }
  `;
  document.head.appendChild(style);
}

function formatClusterBadge(health) {
  const mode = String(health?.clusterHealthMode || '').toUpperCase();
  const state = String(health?.state || '').toUpperCase();
  const leaderId = String(health?.leaderNodeId || health?.nodeId || 'node').trim();
  const nodeId = String(health?.nodeId || leaderId || 'node').trim();

  if (mode === 'SPLIT_BRAIN_FENCED' || state === 'FENCED') {
    return { label: 'FENCED', tone: 'crit' };
  }
  if (mode === 'REDUNDANT_HEALTHY') {
    return { label: `HA HEALTHY · ${leaderId}`, tone: 'ok' };
  }
  if (mode === 'DEGRADED_SIMPLEX') {
    return { label: `SIMPLEX · ${leaderId}`, tone: 'warn' };
  }
  if (mode === 'SYNCING' || state === 'SYNCING') {
    return { label: `SYNCING · ${nodeId}`, tone: 'info' };
  }
  return { label: `HA ${state || 'ACTIVE'} · ${leaderId}`, tone: 'info' };
}

function renderBadgeInto(el, label, tone, titleText, isToolbarPill) {
  if (!el) return;
  el.hidden = false;
  if (titleText) el.title = titleText;
  if (isToolbarPill) {
    el.classList.remove('ha-tone-ok', 'ha-tone-warn', 'ha-tone-info', 'ha-tone-crit');
    el.classList.add(`ha-tone-${tone}`);
  }
  el.textContent = '';
  const dot = document.createElement('span');
  dot.className = `ha-status-dot ${tone}`;
  dot.setAttribute('aria-hidden', 'true');
  const txt = document.createElement('span');
  txt.textContent = label;
  el.appendChild(dot);
  el.appendChild(txt);
}

/**
 * Browser bootstrapper: installs global multi-node failover fetch wrapper and
 * persistent WinCC TIA toolbar pill + bottom status bar cluster badge.
 *
 * @param {{
 *   pillEl?: HTMLElement | null,
 *   statusEl?: HTMLElement | null,
 *   onOpenDiagnostics?: (() => void) | null,
 *   showToast?: ((msg: string, durationMs?: number) => void) | null,
 *   pollIntervalMs?: number,
 *   probeTimeoutMs?: number,
 *   autoNavigateOnCrossOriginAuthLoss?: boolean,
 * }} [options]
 */
export function installRedundancyClientFailover({
  pillEl = null,
  statusEl = null,
  onOpenDiagnostics = null,
  showToast = null,
  pollIntervalMs = 2000,
  probeTimeoutMs = 1800,
  autoNavigateOnCrossOriginAuthLoss = true,
} = {}) {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return {
      controller: null,
      destroy() {},
      pollNow: async () => null,
      getState: () => null,
    };
  }

  injectFailoverStylesOnce();

  let destroyed = false;
  let navTimer = null;
  const originalFetch = window.fetch.bind(window);

  function renderWidgets(snapshot) {
    if (destroyed) return;
    const health = snapshot?.lastHealth;
    if (!health || health.enabled !== true) {
      if (pillEl) pillEl.hidden = true;
      if (statusEl) statusEl.hidden = true;
      return;
    }

    const { label, tone } = formatClusterBadge(health);
    const epochStr = Number.isFinite(Number(health.epoch)) ? String(health.epoch) : '?';
    const clusterStr = health.clusterId || 'cluster';
    const nodeStr = health.nodeId || 'node';
    const tooltip = `High Availability (${clusterStr}) | Active Origin: ${snapshot.activeOrigin || window.location.origin} | Node: ${nodeStr} | Epoch: ${epochStr}`;

    renderBadgeInto(pillEl, label, tone, tooltip, true);
    renderBadgeInto(statusEl, label, tone, tooltip, false);
  }

  const controller = createFailoverController({
    initialOrigin: window.location.origin,
    fetchImpl: originalFetch,
    probeTimeoutMs,
    autoNavigateOnCrossOriginAuthLoss: Boolean(autoNavigateOnCrossOriginAuthLoss),
    navigateImpl: (targetUrl) => {
      if (destroyed || !targetUrl) return;
      if (navTimer) clearTimeout(navTimer);
      navTimer = setTimeout(() => {
        navTimer = null;
        if (!destroyed && window.location && typeof window.location.assign === 'function') {
          window.location.assign(targetUrl);
        }
      }, 350);
    },
    onSwitch: ({ fromOrigin, toOrigin, leaderNodeId, epoch, reason }) => {
      if (destroyed) return;
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('redundancy:origin-switched', {
            detail: { fromOrigin, toOrigin, leaderNodeId, epoch, reason },
          }));
        } catch {
          // Isolate listener errors
        }
      }
      if (typeof showToast === 'function') {
        const target = leaderNodeId || toOrigin;
        const ep = epoch !== null && epoch !== undefined ? ` (epoch ${epoch})` : '';
        showToast(`HA Failover: switched to ${target}${ep}`, 5000);
      }
    },
    onAuthLoss: ({ fromOrigin, toOrigin, targetUrl }) => {
      if (destroyed) return;
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('redundancy:auth-loss', {
            detail: { fromOrigin, toOrigin, targetUrl },
          }));
        } catch {
          // Isolate listener errors
        }
      }
      if (typeof showToast === 'function') {
        if (autoNavigateOnCrossOriginAuthLoss) {
          showToast(`HA Failover: session requires active leader origin — redirecting to ${toOrigin}...`, 5000);
        } else {
          showToast(`HA Failover: session unauthenticated on ${toOrigin} — please re-authenticate or open ${toOrigin}`, 7000);
        }
      }
    },
    onStateChange: renderWidgets,
  });

  const wrappedWindowFetch = (input, init) => controller.fetch(input, init);
  window.fetch = wrappedWindowFetch;

  const globalHandle = Object.freeze({
    getActiveOrigin: () => controller.getActiveOrigin(),
    getState: () => controller.getState(),
    switchToOrigin: (origin, meta) => controller.switchToOrigin(origin, meta),
  });
  window.__ngxRedundancyFailover = globalHandle;

  const handleOpenClick = () => {
    if (typeof onOpenDiagnostics === 'function') {
      onOpenDiagnostics();
    }
  };

  if (pillEl) pillEl.addEventListener('click', handleOpenClick);
  if (statusEl) statusEl.addEventListener('click', handleOpenClick);

  const safePollMs = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) >= 500
    ? Math.trunc(Number(pollIntervalMs))
    : 2000;

  // Hydrate volatile in-memory sessionToken if an authenticated local session already exists
  void controller.fetch(AUTH_SESSION_PATH, { method: 'GET', cache: 'no-store' }).catch(() => {});

  void controller.pollHealth();
  const pollTimer = setInterval(() => {
    if (!destroyed) {
      void controller.pollHealth();
    }
  }, safePollMs);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearInterval(pollTimer);
    if (navTimer) {
      clearTimeout(navTimer);
      navTimer = null;
    }
    if (pillEl) pillEl.removeEventListener('click', handleOpenClick);
    if (statusEl) statusEl.removeEventListener('click', handleOpenClick);
    if (window.fetch === wrappedWindowFetch) {
      window.fetch = originalFetch;
    }
    if (window.__ngxRedundancyFailover === globalHandle) {
      delete window.__ngxRedundancyFailover;
    }
  }

  return {
    controller,
    destroy,
    pollNow: () => controller.pollHealth(),
    getState: () => controller.getState(),
  };
}
