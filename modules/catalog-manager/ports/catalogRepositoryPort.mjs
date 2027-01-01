// Explicit CatalogRepositoryPort contract & runtime validator for Catalog Manager.
// STRICTLY PURE: zero database, filesystem, HTTP, or adapter imports.

export const CATALOG_REPOSITORY_PORT_METHODS = Object.freeze([
  'getReferenceOptions',
  'saveDeviceWithOptionalCsv',
]);

/**
 * Runtime contract validator for CatalogRepositoryPort.
 *
 * @param {any} port
 */
export function assertCatalogRepositoryPort(port) {
  if (!port || typeof port !== 'object') {
    throw new TypeError('Catalog Manager requires a valid CatalogRepositoryPort implementation object.');
  }
  const missing = CATALOG_REPOSITORY_PORT_METHODS.filter(
    (method) => typeof port[method] !== 'function'
  );
  if (missing.length > 0) {
    throw new TypeError(
      `CatalogRepositoryPort implementation is missing required method(s): ${missing.join(', ')}`
    );
  }
  return port;
}
