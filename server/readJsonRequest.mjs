// Hardened JSON request reader with upfront Content-Length check, immediate
// overflow abort (DoS protection), and prototype-pollution key stripping.
export const MAX_PROJECT_BODY_BYTES = 100 * 1024 * 1024;
export const DEFAULT_JSON_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB safe default

const FORBIDDEN_JSON_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

function jsonSanitizeReviver(key, value) {
  if (FORBIDDEN_JSON_KEYS.has(key)) {
    const err = new Error(`Forbidden JSON key "${key}" is not allowed.`);
    err.status = 400;
    err.code = 'FORBIDDEN_KEY';
    throw err;
  }
  return value;
}

function makePayloadTooLargeError(limit) {
  const mb = Math.max(0.01, +(limit / (1024 * 1024)).toFixed(2));
  const error = new Error(`Request payload exceeds maximum size of ${mb} MiB.`);
  error.status = 413;
  error.code = 'PAYLOAD_TOO_LARGE';
  return error;
}

export function readJsonRequest(req, maxBytes = DEFAULT_JSON_BODY_BYTES) {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DEFAULT_JSON_BODY_BYTES;
  return new Promise((resolve, reject) => {
    const rawLen = req?.headers?.['content-length'];
    if (rawLen !== undefined) {
      const declared = Number(rawLen);
      if (Number.isFinite(declared) && declared > limit) {
        req.pause?.();
        reject(makePayloadTooLargeError(limit));
        return;
      }
    }

    let bytes = 0;
    let settled = false;
    const chunks = [];

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > limit) {
        chunks.length = 0;
        req.pause?.();
        fail(makePayloadTooLargeError(limit));
        return;
      }
      chunks.push(buffer);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = bytes > 0 ? Buffer.concat(chunks, bytes).toString('utf8').trim() : '';
        resolve(raw ? JSON.parse(raw, jsonSanitizeReviver) : {});
      } catch (parseErr) {
        if (parseErr?.status) {
          reject(parseErr);
        } else {
          const err = new Error('Invalid JSON request body.');
          err.status = 400;
          err.code = 'INVALID_JSON';
          reject(err);
        }
      }
    });

    req.on('error', () => {
      const err = new Error('Failed to read request body.');
      err.status = 400;
      err.code = 'BODY_READ_ERROR';
      fail(err);
    });

    req.on('aborted', () => {
      const err = new Error('Request stream was aborted.');
      err.status = 400;
      err.code = 'REQUEST_ABORTED';
      fail(err);
    });
  });
}
