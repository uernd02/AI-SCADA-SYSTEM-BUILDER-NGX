/**
 * Database & Migration Port Contracts and Port Assertion Helper
 * for the MERGE AI SCADA SYSTEM BUILDER Enterprise Runtime Database.
 *
 * Pure JS — zero external dependencies.
 */

/**
 * Verifies that an adapter implementation satisfies all required methods of a port contract.
 *
 * @template T
 * @param {T} impl
 * @param {readonly string[]} requiredMethods
 * @param {string} [portName='Port']
 * @returns {T}
 */
export function assertPortImplementation(impl, requiredMethods, portName = 'Port') {
  if (!impl || (typeof impl !== 'object' && typeof impl !== 'function')) {
    throw new TypeError(`${portName} implementation must be a non-null object`);
  }
  if (!Array.isArray(requiredMethods)) {
    throw new TypeError(`requiredMethods for ${portName} must be an array of method names`);
  }

  const missing = [];
  for (const methodName of requiredMethods) {
    if (typeof impl[methodName] !== 'function') {
      missing.push(methodName);
    }
  }

  if (missing.length > 0) {
    throw new TypeError(
      `${portName} implementation is missing required method(s): ${missing.join(', ')}`
    );
  }

  return impl;
}

/**
 * Creates a reusable assertion helper bound to a specific port contract.
 *
 * @param {readonly string[]} requiredMethods
 * @param {string} portName
 */
export function createPortAsserter(requiredMethods, portName) {
  return (impl) => assertPortImplementation(impl, requiredMethods, portName);
}

/**
 * Required method contract for the primary PostgreSQL/TimescaleDB database port.
 */
export const DB_PORT_METHODS = Object.freeze([
  'query',
  'withTransaction',
  'healthCheck',
  'close',
]);

/**
 * Required method contract for schema migration execution and tracking.
 */
export const MIGRATION_PORT_METHODS = Object.freeze([
  'getAppliedMigrations',
  'recordMigration',
  'runMigration',
]);

/**
 * @typedef {object} QueryResult
 * @property {Array<Record<string, unknown>>} rows
 * @property {number | null} rowCount
 */

/**
 * @typedef {object} DbClient
 * @property {(sql: string, params?: unknown[]) => Promise<QueryResult>} query
 */

/**
 * @typedef {object} DbPort
 * @property {(sql: string, params?: unknown[]) => Promise<QueryResult>} query
 * @property {<T>(fn: (client: DbClient) => Promise<T>, options?: { isolationLevel?: string }) => Promise<T>} withTransaction
 * @property {() => Promise<{ ok: boolean, latencyMs?: number, serverVersion?: string, timescaleVersion?: string | null }>} healthCheck
 * @property {() => Promise<void>} close
 */

/**
 * @typedef {object} MigrationPort
 * @property {() => Promise<Array<{ version: string, module_key: string, checksum: string, applied_at: string }>>} getAppliedMigrations
 * @property {(entry: { version: string, module_key: string, checksum: string, execution_ms?: number }) => Promise<void>} recordMigration
 * @property {(migration: { version: string, module_key: string, sql: string, checksum: string }) => Promise<{ applied: boolean }>} runMigration
 */

export const assertDbPort = createPortAsserter(DB_PORT_METHODS, 'DbPort');
export const assertMigrationPort = createPortAsserter(MIGRATION_PORT_METHODS, 'MigrationPort');
