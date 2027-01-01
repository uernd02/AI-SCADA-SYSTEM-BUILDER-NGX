// Core HTTP transport utilities for MERGE AI SCADA modular runtime.
// Zero external dependencies — Node.js built-ins only.

/**
 * Create a structured Error with an HTTP status code and optional metadata.
 *
 * @param {number} status
 * @param {string} message
 * @param {Record<string, unknown>} [extra]
 * @returns {Error & { status: number }}
 */
export function createHttpError(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

const PROTO_POLLUTION_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

/**
 * JSON.parse reviver that strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 *
 * @param {string} key
 * @param {unknown} value
 */
export function sanitizeJsonReviver(key, value) {
  if (PROTO_POLLUTION_KEYS.has(key)) {
    throw createHttpError(400, `Forbidden JSON key "${key}" is not allowed.`, {
      code: 'FORBIDDEN_KEY',
    });
  }
  return value;
}

/**
 * IEC 62443 centralized browser CSRF guard for mutating API endpoints (`POST`/`PUT`/`PATCH`/`DELETE`).
 * - Rejects cross-site / cross-port `Sec-Fetch-Site` headers (anything other than `same-origin` or `none`).
 * - Rejects malformed or cross-origin `Origin` and `Referer` headers (exact scheme + host:port match,
 *   or membership in explicitly allowlisted HA peer origins).
 * - Rejects browser simple-request non-JSON `Content-Type` (`text/plain`, `application/x-www-form-urlencoded`)
 *   on JSON mutation endpoints unless explicitly exempted (e.g., multipart/binary uploads).
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {{ allowedOrigins?: string[] | Set<string>, allowNonJsonContentType?: boolean, requireOriginHeader?: boolean }} [options]
 * @returns {{ ok: true } | { ok: false, status: number, code: string, error: string }}
 */
export function checkBrowserCsrf(
  req,
  { allowedOrigins = null, allowNonJsonContentType = false, requireOriginHeader = false } = {}
) {
  const method = String(req?.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }

  const allowedSet = allowedOrigins instanceof Set
    ? allowedOrigins
    : Array.isArray(allowedOrigins)
      ? new Set(allowedOrigins.map((o) => String(o || '').trim().toLowerCase()).filter(Boolean))
      : null;

  const hostHeader = String(req?.headers?.host || '').trim().toLowerCase();
  const rawOrigin = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  const rawReferer = typeof req?.headers?.referer === 'string' ? req.headers.referer.trim() : '';
  const secFetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase();

  const isAllowedOriginString = (candidate) => {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (hostHeader && parsed.host.toLowerCase() === hostHeader) return true;
      if (allowedSet && allowedSet.has(parsed.origin.toLowerCase())) return true;
      return false;
    } catch {
      return false;
    }
  };

  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    // Allow ONLY explicitly configured HA peer origins (never match hostHeader across schemes!)
    let explicitPeerAllowed = false;
    if (rawOrigin && allowedSet && allowedSet.size > 0) {
      try {
        const parsedPeer = new URL(rawOrigin);
        explicitPeerAllowed =
          (parsedPeer.protocol === 'http:' || parsedPeer.protocol === 'https:') &&
          allowedSet.has(parsedPeer.origin.toLowerCase());
      } catch {
        explicitPeerAllowed = false;
      }
    }
    if (!explicitPeerAllowed) {
      return {
        ok: false,
        status: 403,
        code: 'CSRF_FORBIDDEN',
        error: 'Cross-site or cross-port state-changing request blocked by CSRF policy.',
      };
    }
  }

  if (rawOrigin) {
    if (!isAllowedOriginString(rawOrigin)) {
      return {
        ok: false,
        status: 403,
        code: 'CSRF_ORIGIN_MISMATCH',
        error: 'Cross-origin request blocked by CSRF policy.',
      };
    }
  } else if (rawReferer) {
    if (!isAllowedOriginString(rawReferer)) {
      return {
        ok: false,
        status: 403,
        code: 'CSRF_ORIGIN_MISMATCH',
        error: 'Cross-origin Referer blocked by CSRF policy.',
      };
    }
  } else if (requireOriginHeader) {
    return {
      ok: false,
      status: 403,
      code: 'CSRF_ORIGIN_REQUIRED',
      error: 'Origin or Referer header is required for state-changing requests.',
    };
  }

  if (!allowNonJsonContentType) {
    const rawCt = String(req?.headers?.['content-type'] || '').trim().toLowerCase();
    const mediaType = rawCt.split(';')[0].trim();
    if (mediaType && mediaType !== 'application/json' && !mediaType.endsWith('+json')) {
      return {
        ok: false,
        status: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        error: 'State-changing API requests must use Content-Type: application/json.',
      };
    }
  }

  return { ok: true };
}

/**
 * Send a JSON response with security & cache-control headers.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
export function sendJson(res, status, payload) {
  if (!res || res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.end(JSON.stringify(payload));
}

/**
 * Send a text or binary response with explicit content type and optional headers.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} contentType
 * @param {string | Buffer | Uint8Array} body
 * @param {Record<string, string | number | string[]>} [extraHeaders]
 */
export function sendText(res, status, contentType, body, extraHeaders = {}) {
  if (!res || res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader('Content-Type', contentType || 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (value !== undefined && value !== null) {
        res.setHeader(key, value);
      }
    }
  }
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
    res.end(body);
  } else {
    res.end(String(body ?? ''));
  }
}

/**
 * Safely stream and parse a JSON request body with strict byte-size enforcement.
 * Throws structured HTTP errors (413 Payload Too Large, 400 Invalid JSON).
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes=2097152]
 * @returns {Promise<any>}
 */
export function readJsonBody(req, maxBytes = 2_097_152) {
  return new Promise((resolve, reject) => {
    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 2_097_152;
    const rawContentLength = req?.headers?.['content-length'];
    if (rawContentLength !== undefined) {
      const declared = Number(rawContentLength);
      if (Number.isFinite(declared) && declared > limit) {
        reject(createHttpError(413, `Request payload exceeds maximum size of ${limit} bytes.`, { code: 'PAYLOAD_TOO_LARGE', maxBytes: limit }));
        req.resume?.();
        return;
      }
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const succeed = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > limit) {
        fail(createHttpError(413, `Request payload exceeds maximum size of ${limit} bytes.`, { code: 'PAYLOAD_TOO_LARGE', maxBytes: limit }));
        req.pause?.();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      if (totalBytes === 0) {
        succeed({});
        return;
      }
      const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
      if (!raw) {
        succeed({});
        return;
      }
      try {
        succeed(JSON.parse(raw, sanitizeJsonReviver));
      } catch (parseErr) {
        if (parseErr?.status) {
          fail(parseErr);
        } else {
          fail(createHttpError(400, 'Invalid JSON request body.', { code: 'INVALID_JSON' }));
        }
      }
    });

    req.on('error', (err) => {
      fail(createHttpError(400, `Failed to read request body: ${err?.message || 'stream error'}`, { code: 'BODY_READ_ERROR' }));
    });

    req.on('aborted', () => {
      fail(createHttpError(400, 'Request stream was aborted before completion.', { code: 'REQUEST_ABORTED' }));
    });
  });
}

/**
 * Parse page/limit/offset query parameters safely.
 *
 * @param {URL | URLSearchParams | string} url
 * @param {{ defaultLimit?: number, maxLimit?: number | null }} [options]
 * @returns {{ page: number, limit: number, offset: number }}
 */
export function parsePagination(url, { defaultLimit = 50, maxLimit = 500 } = {}) {
  let params;
  if (url instanceof URLSearchParams) {
    params = url;
  } else if (url && typeof url === 'object' && url.searchParams instanceof URLSearchParams) {
    params = url.searchParams;
  } else if (typeof url === 'string') {
    const parsed = new URL(url, 'http://localhost');
    params = parsed.searchParams;
  } else {
    params = new URLSearchParams();
  }

  const rawPage = Number(params.get('page'));
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  const rawLimit = params.get('limit');
  let limit = defaultLimit;
  if (rawLimit !== null && rawLimit !== '') {
    const parsedLimit = Number(rawLimit);
    if (Number.isInteger(parsedLimit) && parsedLimit >= 1) {
      limit = parsedLimit;
    }
  }
  if (typeof maxLimit === 'number' && Number.isFinite(maxLimit) && maxLimit >= 1) {
    limit = Math.min(limit, Math.floor(maxLimit));
  }

  const rawOffset = params.get('offset');
  let offset = (page - 1) * limit;
  if (rawOffset !== null && rawOffset !== '') {
    const parsedOffset = Number(rawOffset);
    if (Number.isInteger(parsedOffset) && parsedOffset >= 0) {
      offset = parsedOffset;
    }
  }

  return { page, limit, offset };
}

/**
 * Escape a CSV cell value while preventing spreadsheet formula injection (=, +, -, @, tab, CR).
 * Pure signed numeric values (e.g., -12.5, +4) are preserved safely without quote-prefixing.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  let text = String(value);
  const trimmed = text.trimStart();
  const isPureSignedNumber = /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
  if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(trimmed))) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}
