// Typed domain error hierarchy for Central License Authority.
// Ensures safe, predictable HTTP status codes without leaking internal SQL or stack traces.

export class LicenseDomainError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string, any>} [details]
   */
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'LicenseDomainError';
    this.status = Number.isInteger(status) ? status : 500;
    this.code = String(code || 'LICENSE_ERROR');
    this.details = details && typeof details === 'object' ? details : null;
  }

  toPublicJson() {
    const out = {
      ok: false,
      code: this.code,
      error: this.message,
    };
    if (this.details) {
      out.details = this.details;
    }
    return out;
  }
}

export function badRequest(code, message, details = null) {
  return new LicenseDomainError(400, code, message, details);
}

export function unauthorized(code, message) {
  return new LicenseDomainError(401, code, message);
}

export function forbidden(code, message, details = null) {
  return new LicenseDomainError(403, code, message, details);
}

export function notFound(code, message) {
  return new LicenseDomainError(404, code, message);
}

export function conflict(code, message, details = null) {
  return new LicenseDomainError(409, code, message, details);
}

export function tooManyRequests(message, retryAfterSec = 60) {
  return new LicenseDomainError(429, 'RATE_LIMIT_EXCEEDED', message, { retryAfterSec });
}
