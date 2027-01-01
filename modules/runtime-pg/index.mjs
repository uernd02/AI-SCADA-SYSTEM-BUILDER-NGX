/**
 * Public entrypoint for the MERGE AI SCADA SYSTEM BUILDER opt-in
 * PostgreSQL 16 + TimescaleDB runnable runtime module (`modules/runtime-pg`).
 */

export { createPgRunnableRuntime } from './services/runtimeBootstrap.mjs';
export { createPgPool, resolvePgConfig } from './infrastructure/pgPool.mjs';
export { detectTimescaleCapabilities } from './infrastructure/timescaleAdapter.mjs';
export {
  runDynamicMigrations,
  disableModule,
  getInstalledModules,
  listRuntimeTables,
} from './infrastructure/migrationRunner.mjs';
export { buildBackupPlan } from './services/backupPlanner.mjs';
export { createReportContributorRegistry } from './services/reportContributorRegistry.mjs';
export {
  MODULE_KEYS,
  OPTIONAL_MODULE_KEYS,
  EXPECTED_TABLE_COUNTS,
  OPCUA_STATUS,
} from './domain/constants.mjs';
export {
  generateUuidV7,
  deriveKeyFromSecret,
  verifyEventHashChain,
} from './domain/security.mjs';
