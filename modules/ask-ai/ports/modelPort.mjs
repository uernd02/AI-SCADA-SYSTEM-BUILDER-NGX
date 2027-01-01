// Explicit ModelPort contract & runtime validator for Ask AI.
// STRICTLY PURE: zero DB, HTTP, or adapter imports.

export const MODEL_PORT_METHODS = Object.freeze([
  'listModels',
  'json',
]);

/**
 * Runtime contract validator for ModelPort.
 *
 * @param {any} port
 */
export function assertModelPort(port) {
  if (!port || typeof port !== 'object') {
    throw new TypeError('Ask AI requires a valid ModelPort implementation object.');
  }
  const missing = MODEL_PORT_METHODS.filter((method) => typeof port[method] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`ModelPort implementation is missing required method(s): ${missing.join(', ')}`);
  }
  return port;
}
