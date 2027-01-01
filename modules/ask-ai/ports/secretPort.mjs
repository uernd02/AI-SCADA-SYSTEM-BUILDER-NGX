// Explicit SecretPort contract & runtime validator for Ask AI.
// STRICTLY PURE: zero DB, HTTP, or adapter imports.

export const SECRET_PORT_METHODS = Object.freeze([
  'getEncryptionKey',
  'seal',
  'open',
  'clear',
]);

/**
 * Runtime contract validator for SecretPort.
 *
 * @param {any} port
 */
export function assertSecretPort(port) {
  if (!port || typeof port !== 'object') {
    throw new TypeError('Ask AI requires a valid SecretPort implementation object.');
  }
  const missing = SECRET_PORT_METHODS.filter((method) => typeof port[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`SecretPort implementation is missing required method(s): ${missing.join(', ')}`);
  }
  return port;
}
