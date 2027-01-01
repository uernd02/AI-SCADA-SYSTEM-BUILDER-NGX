// Explicit AuditPort contract & runtime validator for Ask AI.
// STRICTLY PURE: zero DB, HTTP, or adapter imports.

export const AUDIT_PORT_METHODS = Object.freeze([
  'record',
]);

/**
 * Runtime contract validator for AuditPort.
 *
 * @param {any} port
 */
export function assertAuditPort(port) {
  if (!port || typeof port !== 'object') {
    throw new TypeError('Ask AI requires a valid AuditPort implementation object.');
  }
  const missing = AUDIT_PORT_METHODS.filter((method) => typeof port[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`AuditPort implementation is missing required method(s): ${missing.join(', ')}`);
  }
  return port;
}
