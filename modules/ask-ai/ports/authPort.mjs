// Explicit AuthPort contract & runtime validator for Ask AI.
// STRICTLY PURE: zero DB, HTTP, or adapter imports.

export const AUTH_PORT_METHODS = Object.freeze([
  'resolveActor',
  'createAdminSession',
]);

/**
 * Runtime contract validator for AuthPort.
 *
 * @param {any} port
 */
export function assertAuthPort(port) {
  if (!port || typeof port !== 'object') {
    throw new TypeError('Ask AI requires a valid AuthPort implementation object.');
  }
  const missing = AUTH_PORT_METHODS.filter((method) => typeof port[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`AuthPort implementation is missing required method(s): ${missing.join(', ')}`);
  }
  return port;
}
