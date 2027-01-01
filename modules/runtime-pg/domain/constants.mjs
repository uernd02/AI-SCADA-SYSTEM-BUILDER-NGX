/**
 * Domain constants, module keys, expected schema table counts,
 * PostgreSQL INT32-safe OPC-UA quality/status codes, and enums
 * for the MERGE AI SCADA SYSTEM BUILDER Enterprise Runtime Database.
 *
 * Pure JS — zero external dependencies.
 */

export const MODULE_KEYS = Object.freeze([
  'core',
  'mod_realtime',
  'mod_historian',
  'mod_trends',
  'mod_alarms',
  'mod_events',
  'mod_auth',
  'mod_design',
  'mod_recipes',
  'mod_scheduler',
  'mod_reports',
  'mod_ngx_ai',
  'mod_integrations',
  'mod_redundancy',
]);

export const OPTIONAL_MODULE_KEYS = Object.freeze(
  MODULE_KEYS.filter((key) => key !== 'core')
);

export const EXPECTED_TABLE_COUNTS = Object.freeze({
  core: 17,
  mod_realtime: 1,
  mod_historian: 8,
  mod_trends: 2,
  mod_alarms: 4,
  mod_events: 1,
  mod_auth: 5,
  mod_design: 4,
  mod_recipes: 5,
  mod_scheduler: 5,
  mod_reports: 3,
  mod_ngx_ai: 4,
  mod_integrations: 3,
  mod_redundancy: 2,
  total: 64,
});

/**
 * PostgreSQL 32-bit signed INTEGER safe OPC-UA status codes
 * (strictly within [-2147483648, 2147483647]).
 */
export const OPCUA_STATUS = Object.freeze({
  GOOD: 0,
  UNCERTAIN_LAST_USABLE: 1073741824,
  BAD: -2147483648,
  BAD_COMM_FAILURE: -2147483647,
  BAD_SENSOR_FAILURE: -2147483646,
  BAD_OUT_OF_RANGE: -2147483645,
  BAD_NOT_CONNECTED: -2147483644,
});

export const ASSET_NODE_TYPES = Object.freeze([
  'site',
  'area',
  'line',
  'equipment',
]);

export const TRANSPORT_KINDS = Object.freeze([
  'tcp',
  'serial',
  'broker',
  'native',
]);

export const ACCESS_MODES = Object.freeze([
  'read',
  'write',
  'read_write',
]);

export const STORAGE_MODES = Object.freeze([
  'periodic',
  'cov_only',
  'cov_with_heartbeat',
  'disabled',
]);

export const SAMPLE_STRATEGIES = Object.freeze([
  'instant_snapshot',
  'window_min_max_avg',
]);

export const POLICY_TARGET_TYPES = Object.freeze([
  'project',
  'asset_node',
  'device',
  'tag',
]);

export const ALARM_STATES = Object.freeze([
  'NORMAL',
  'UNACK_ACTIVE',
  'ACK_ACTIVE',
  'UNACK_RTN',
]);

export const SUPPRESSION_STATES = Object.freeze([
  'NONE',
  'SHELVED',
  'SUPPRESSED_BY_DESIGN',
  'OUT_OF_SERVICE',
]);

export const ALARM_PRIORITIES = Object.freeze([
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
]);

export const ALARM_LIMIT_TYPES = Object.freeze([
  'HIHI',
  'HI',
  'LO',
  'LOLO',
  'STATE',
  'ROC',
  'DEV',
]);

export const MISFIRE_POLICIES = Object.freeze([
  'skip',
  'run_immediately',
  'run_once',
]);

export const REPORT_KINDS = Object.freeze([
  'operational',
  'alarm',
  'event',
  'scheduler',
  'final_combined',
]);

export const MODULE_STATUSES = Object.freeze([
  'ACTIVE',
  'DISABLED',
  'ARCHIVED',
]);

export const TAG_DATA_TYPES = Object.freeze([
  'bool',
  'boolean',
  'int8',
  'uint8',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'int64',
  'uint64',
  'float32',
  'float64',
  'number',
  'string',
  'json',
  'bytes',
]);

export const CUSTOM_FIELD_ENTITY_TYPES = Object.freeze([
  'project',
  'asset_node',
  'device',
  'tag',
  'alarm_rule',
  'recipe',
  'schedule',
  'report',
  'screen',
  'user',
  'connector',
]);

export const CUSTOM_FIELD_VALUE_TYPES = Object.freeze([
  'string',
  'number',
  'integer',
  'boolean',
  'enum',
  'date',
  'datetime',
  'json',
]);

/** Minimum polling / historian interval: 0.1 seconds (100 ms). */
export const INTERVAL_MS_MIN = 100;

/** Maximum polling / historian interval: 366 days (31,622,400,000 ms). */
export const INTERVAL_MS_MAX = 31622400000;
