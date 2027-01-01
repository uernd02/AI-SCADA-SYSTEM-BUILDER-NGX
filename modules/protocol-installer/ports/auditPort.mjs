// Protocol Installer Module — Audit Port Contract (PURE, ZERO I/O)

export const AUDIT_PORT_METHODS = Object.freeze([
  'record',
]);

/**
 * Runtime contract validator for AuditPort.
 *
 * @param {any} audit
 */
export function assertAuditPort(audit) {
  if (!audit || typeof audit !== 'object') {
    throw new TypeError('Protocol Installer requires a valid AuditPort implementation object.');
  }
  const missing = AUDIT_PORT_METHODS.filter(
    (method) => typeof audit[method] !== 'function'
  );
  if (missing.length > 0) {
    throw new TypeError(
      `AuditPort implementation is missing required method(s): ${missing.join(', ')}`
    );
  }
  return audit;
}
