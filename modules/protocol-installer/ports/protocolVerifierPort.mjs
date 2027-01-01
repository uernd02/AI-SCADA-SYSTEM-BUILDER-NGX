// Protocol Installer Module — Protocol Verifier Port Contract (PURE, ZERO I/O)

export const PROTOCOL_VERIFIER_PORT_METHODS = Object.freeze([
  'decodeBase64',
  'verifyArchive',
  'previewArchive',
]);

/**
 * Runtime contract validator for ProtocolVerifierPort.
 *
 * @param {any} verifier
 */
export function assertProtocolVerifierPort(verifier) {
  if (!verifier || typeof verifier !== 'object') {
    throw new TypeError('Protocol Installer requires a valid ProtocolVerifierPort implementation object.');
  }
  const missing = PROTOCOL_VERIFIER_PORT_METHODS.filter(
    (method) => typeof verifier[method] !== 'function'
  );
  if (missing.length > 0) {
    throw new TypeError(
      `ProtocolVerifierPort implementation is missing required method(s): ${missing.join(', ')}`
    );
  }
  return verifier;
}
