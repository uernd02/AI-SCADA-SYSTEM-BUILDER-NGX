// HTTP/HTTPS Client Adapter communicating with the Central License Authority (`license-server/`).
// Hardened against:
//   - Redirect token leakage (`redirect: 'error'`)
//   - DNS-resolution SSRF / cloud-metadata bypass (`dns.lookup(..., { all: true })` + `isBlockedIpAddress`)
//   - Unbounded memory exhaustion (bounded response byte cap; 6 MB for large remote bundle manifests)
//   - Slowloris / hanging sockets (AbortSignal timeout)
//   - Secret leakage in error messages (never echoes Bearer token)

import { lookup } from 'node:dns/promises';

import { createHttpError } from '../../_core/httpUtils.mjs';
import { isBlockedIpAddress } from '../domain/contracts.mjs';

const DEFAULT_TIMEOUT_MS = 15_000;
const SIGN_BUNDLE_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const SIGN_BUNDLE_MAX_RESPONSE_BYTES = 6 * 1024 * 1024;

async function assertSafeResolvedTarget(urlObj) {
  const rawHost = String(urlObj.hostname || '').replace(/^\[|\]$/g, '');
  if (!rawHost || isBlockedIpAddress(rawHost)) {
    throw createHttpError(400, 'Central License Server target host is forbidden by SSRF policy.', {
      code: 'FORBIDDEN_LICENSE_SERVER_HOST',
    });
  }
  let records;
  try {
    records = await lookup(rawHost, { all: true, verbatim: true });
  } catch {
    throw createHttpError(502, 'Unable to resolve Central License Server hostname.', {
      code: 'LICENSE_SERVER_UNREACHABLE',
    });
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw createHttpError(502, 'Central License Server hostname resolved to no IP addresses.', {
      code: 'LICENSE_SERVER_UNREACHABLE',
    });
  }
  for (const rec of records) {
    if (!rec?.address || isBlockedIpAddress(rec.address)) {
      throw createHttpError(400, 'Central License Server hostname resolved to a forbidden IP address.', {
        code: 'FORBIDDEN_LICENSE_SERVER_HOST',
      });
    }
  }
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const cl = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    throw createHttpError(502, 'License Server response exceeded maximum size limit.', {
      code: 'LICENSE_SERVER_RESPONSE_TOO_LARGE',
    });
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const txt = await response.text();
    if (Buffer.byteLength(txt, 'utf8') > maxBytes) {
      throw createHttpError(502, 'License Server response exceeded maximum size limit.', {
        code: 'LICENSE_SERVER_RESPONSE_TOO_LARGE',
      });
    }
    return txt;
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw createHttpError(502, 'License Server response exceeded maximum size limit.', {
        code: 'LICENSE_SERVER_RESPONSE_TOO_LARGE',
      });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createHttpLicenseAuthorityClient({ getConnectionConfig }) {
  if (typeof getConnectionConfig !== 'function') {
    throw new Error('createHttpLicenseAuthorityClient requires getConnectionConfig().');
  }

  async function requestJson({
    method = 'GET',
    pathname,
    query = null,
    body = null,
    requireAdmin = true,
    actor = 'admin',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResponseBytes = MAX_RESPONSE_BYTES,
    connectionOverride = null,
  }) {
    const cfg = connectionOverride || getConnectionConfig();
    if (!cfg?.licenseServerUrl) {
      throw createHttpError(
        503,
        'Central License Server URL is not configured. Configure License Server connection in Admin settings first.',
        { code: 'LICENSE_SERVER_NOT_CONFIGURED' }
      );
    }
    if (requireAdmin && !cfg.adminApiToken) {
      throw createHttpError(
        503,
        'Central License Server Admin Bearer Token is not configured.',
        { code: 'LICENSE_SERVER_TOKEN_MISSING' }
      );
    }

    const base = cfg.licenseServerUrl.replace(/\/+$/, '');
    const targetUrl = new URL(`${base}${pathname}`);
    if (query && typeof query === 'object') {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && String(v) !== '') {
          targetUrl.searchParams.set(k, String(v));
        }
      }
    }

    // Post-DNS SSRF verification before opening outbound socket
    await assertSafeResolvedTarget(targetUrl);

    const headers = {
      Accept: 'application/json',
    };
    if (requireAdmin) {
      headers.Authorization = `Bearer ${cfg.adminApiToken}`;
      if (actor) {
        headers['X-Admin-Actor'] = String(actor).replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
      }
    }
    let payloadStr;
    if (body !== null && body !== undefined && method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      payloadStr = JSON.stringify(body);
    }

    let response;
    try {
      response = await fetch(targetUrl.toString(), {
        method,
        headers,
        body: payloadStr,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw createHttpError(
        isTimeout ? 504 : 502,
        isTimeout
          ? 'Central License Server request timed out.'
          : 'Unable to connect to Central License Server. Verify URL, TLS, and network reachability.',
        { code: isTimeout ? 'LICENSE_SERVER_TIMEOUT' : 'LICENSE_SERVER_UNREACHABLE' }
      );
    }

    const rawText = await readBoundedText(response, maxResponseBytes);
    let parsed = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const upstreamStatus = response.status >= 400 && response.status <= 599 ? response.status : 502;
      const mappedStatus = upstreamStatus === 401 ? 502 : upstreamStatus;
      const upstreamCode = typeof parsed?.code === 'string' && parsed.code
        ? parsed.code
        : (upstreamStatus === 401 ? 'LICENSE_SERVER_AUTH_FAILED' : 'LICENSE_SERVER_ERROR');
      const upstreamMsg = typeof parsed?.error === 'string' && parsed.error
        ? parsed.error.slice(0, 400)
        : `License Server responded with HTTP ${response.status}.`;
      throw createHttpError(
        mappedStatus,
        upstreamStatus === 401
          ? 'Central License Server rejected the configured Admin Bearer Token (HTTP 401).'
          : upstreamMsg,
        { code: upstreamCode, upstreamStatus }
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      throw createHttpError(502, 'Central License Server returned non-JSON response.', {
        code: 'LICENSE_SERVER_BAD_RESPONSE',
      });
    }

    return parsed;
  }

  return Object.freeze({
    getHealth: (opts = {}) =>
      requestJson({ method: 'GET', pathname: '/health', requireAdmin: false, ...opts }),
    getPublicKeys: (opts = {}) =>
      requestJson({ method: 'GET', pathname: '/api/v1/public-keys', requireAdmin: false, ...opts }),
    listCustomers: (actor, opts = {}) =>
      requestJson({ method: 'GET', pathname: '/api/v1/admin/customers', actor, ...opts }),
    createCustomer: (payload, actor, opts = {}) =>
      requestJson({ method: 'POST', pathname: '/api/v1/admin/customers', body: payload, actor, ...opts }),
    registerProject: (payload, actor, opts = {}) =>
      requestJson({ method: 'POST', pathname: '/api/v1/admin/projects', body: payload, actor, ...opts }),
    getProject: (projectId, actor, opts = {}) =>
      requestJson({
        method: 'GET',
        pathname: `/api/v1/admin/projects/${encodeURIComponent(projectId)}`,
        actor,
        ...opts,
      }),
    listLicenses: (filter, actor, opts = {}) =>
      requestJson({ method: 'GET', pathname: '/api/v1/admin/licenses', query: filter, actor, ...opts }),
    getLicenseDetails: (licenseId, actor, opts = {}) =>
      requestJson({
        method: 'GET',
        pathname: `/api/v1/admin/licenses/${encodeURIComponent(licenseId)}`,
        actor,
        ...opts,
      }),
    issueInstallLicense: (payload, actor, opts = {}) =>
      requestJson({ method: 'POST', pathname: '/api/v1/admin/licenses', body: payload, actor, ...opts }),
    revokeLicense: (licenseId, payload, actor, opts = {}) =>
      requestJson({
        method: 'POST',
        pathname: `/api/v1/admin/licenses/${encodeURIComponent(licenseId)}/revoke`,
        body: payload,
        actor,
        ...opts,
      }),
    deactivateSeat: (activationId, payload, actor, opts = {}) =>
      requestJson({
        method: 'POST',
        pathname: `/api/v1/admin/activations/${encodeURIComponent(activationId)}/deactivate`,
        body: payload,
        actor,
        ...opts,
      }),
    issueTagLimitUnlock: (licenseId, payload, actor, opts = {}) =>
      requestJson({
        method: 'POST',
        pathname: `/api/v1/admin/licenses/${encodeURIComponent(licenseId)}/unlock-tags`,
        body: payload,
        actor,
        ...opts,
      }),
    verifyAuditIntegrity: (query, actor, opts = {}) =>
      requestJson({
        method: 'GET',
        pathname: '/api/v1/admin/audit/verify',
        query,
        actor,
        ...opts,
      }),
    signRuntimeBundle: (unsignedPayload, actor, opts = {}) =>
      requestJson({
        method: 'POST',
        pathname: '/api/v1/admin/bundles/sign',
        body: { payload: unsignedPayload },
        actor,
        timeoutMs: SIGN_BUNDLE_TIMEOUT_MS,
        maxResponseBytes: SIGN_BUNDLE_MAX_RESPONSE_BYTES,
        ...opts,
      }),
  });
}
