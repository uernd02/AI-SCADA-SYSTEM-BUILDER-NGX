// Protocol Installer Module — Protocol Storage Port Contract (PURE, ZERO I/O)

export const PROTOCOL_STORAGE_PORT_METHODS = Object.freeze([
  'listInstalledVersions',
  'saveInstalledPackage',
  'reloadRuntimeProtocols',
]);

/**
 * Runtime contract validator for ProtocolStoragePort.
 *
 * @param {any} storage
 */
export function assertProtocolStoragePort(storage) {
  if (!storage || typeof storage !== 'object') {
    throw new TypeError('Protocol Installer requires a valid ProtocolStoragePort implementation object.');
  }
  const missing = PROTOCOL_STORAGE_PORT_METHODS.filter(
    (method) => typeof storage[method] !== 'function'
  );
  if (missing.length > 0) {
    throw new TypeError(
      `ProtocolStoragePort implementation is missing required method(s): ${missing.join(', ')}`
    );
  }
  return storage;
}
