// Guardrail #7 — Split Config Backup vs Historian / Audit Cold Archive Planner.
// Separates lightweight SCADA configuration & operational metadata tables from
// high-volume append-only historian time-series and audit log tables so routine
// config backups remain sub-second and deterministic.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { listRuntimeTables } from '../infrastructure/migrationRunner.mjs';

/**
 * High-volume append-only / time-series tables excluded from routine config
 * backups and routed to independent chunk/partition cold archival.
 */
export const COLD_ARCHIVE_TABLES = Object.freeze([
  'hist_samples',
  'hist_window_samples',
  'hist_rollups_1m',
  'hist_rollups_1h',
  'hist_rollups_1d',
  'event_log',
]);

/**
 * Lightweight configuration, security, automation, and operational metadata
 * tables grouped by runtime module key (58 tables across 14 modules;
 * combined with the 6 COLD_ARCHIVE_TABLES = 64 Enterprise ERD v2 tables).
 */
export const CONFIG_TABLE_GROUPS = Object.freeze({
  core: Object.freeze([
    'core_projects',
    'core_app_branding',
    'core_installed_modules',
    'core_schema_migrations',
    'core_entitlement_grants',
    'core_asset_nodes',
    'core_devices',
    'core_device_tcp_endpoints',
    'core_device_serial_endpoints',
    'core_device_broker_endpoints',
    'core_tags',
    'core_tag_revisions',
    'core_tag_protocol_bindings',
    'core_tag_modbus_bindings',
    'core_feature_tag_access',
    'core_custom_field_defs',
    'core_custom_field_values',
  ]),
  mod_realtime: Object.freeze([
    'rt_dashboard_pins',
  ]),
  mod_historian: Object.freeze([
    'hist_storage_policies',
    'hist_policy_assignments',
    'hist_quality_gaps',
  ]),
  mod_trends: Object.freeze([
    'trend_views',
    'trend_pens',
  ]),
  mod_alarms: Object.freeze([
    'alarm_rules',
    'alarm_events',
    'alarm_active_state',
    'alarm_suppression_log',
  ]),
  mod_auth: Object.freeze([
    'auth_roles',
    'auth_role_permissions',
    'auth_users',
    'auth_user_resource_scopes',
    'auth_sessions',
  ]),
  mod_design: Object.freeze([
    'design_scenes',
    'design_assets',
    'design_nodes',
    'design_tag_bindings',
  ]),
  mod_recipes: Object.freeze([
    'recipe_templates',
    'recipe_versions',
    'recipe_items',
    'recipe_executions',
    'recipe_execution_steps',
  ]),
  mod_scheduler: Object.freeze([
    'sched_calendars',
    'sched_calendar_exceptions',
    'sched_jobs',
    'sched_job_actions',
    'sched_runs',
  ]),
  mod_reports: Object.freeze([
    'report_templates',
    'report_schedules',
    'report_runs',
  ]),
  mod_ngx_ai: Object.freeze([
    'ai_provider_settings',
    'ai_tag_knowledge',
    'ai_conversations',
    'ai_messages',
  ]),
  mod_integrations: Object.freeze([
    'api_keys',
    'webhook_endpoints',
    'webhook_deliveries',
  ]),
  mod_redundancy: Object.freeze([
    'cluster_nodes',
    'cluster_leases',
  ]),
});

const COLD_ARCHIVE_SET = new Set(COLD_ARCHIVE_TABLES);

/**
 * Query PostgreSQL `pg_total_relation_size` for a list of existing public tables,
 * summing leaf partition sizes via `pg_partition_tree` for declarative partitioned tables.
 *
 * @param {{ query: Function }} db
 * @param {string[]} tableNames
 * @returns {Promise<Map<string, number>>}
 */
async function fetchRelationSizes(db, tableNames) {
  const sizes = new Map();
  if (!Array.isArray(tableNames) || tableNames.length === 0) {
    return sizes;
  }

  const res = await db.query(
    `
    SELECT
      c.relname AS table_name,
      CASE
        WHEN c.relkind = 'p' THEN COALESCE(
          (
            SELECT SUM(pg_total_relation_size(pt.relid))
            FROM pg_partition_tree(c.oid) pt
            WHERE pt.isleaf
          ),
          0
        )
        ELSE COALESCE(pg_total_relation_size(c.oid), 0)
      END::bigint AS total_bytes
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = ANY($1::text[])
    ORDER BY c.relname ASC
    `,
    [tableNames],
  );

  for (const row of res.rows) {
    sizes.set(String(row.table_name), Number(row.total_bytes || 0));
  }
  return sizes;
}

/**
 * Build a Guardrail #7 split backup plan for the current runtime database,
 * separating fast config/metadata `pg_dump` backups from historian/audit cold archive.
 *
 * @param {{ query: Function }} db
 * @param {{ projectId?: string | null }} [options]
 */
export async function buildBackupPlan(db, { projectId = null } = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('buildBackupPlan requires a pool or client with a query() method.');
  }

  const existingTables = await listRuntimeTables(db);
  const sizeByTable = await fetchRelationSizes(db, existingTables);

  const configTables = [];
  const coldTables = [];

  for (const tableName of existingTables) {
    if (COLD_ARCHIVE_SET.has(tableName)) {
      coldTables.push(tableName);
    } else {
      configTables.push(tableName);
    }
  }

  const configTableSizes = {};
  let configEstimatedBytes = 0;
  for (const tableName of configTables) {
    const bytes = sizeByTable.get(tableName) ?? 0;
    configTableSizes[tableName] = bytes;
    configEstimatedBytes += bytes;
  }

  const coldTableSizes = {};
  let coldEstimatedBytes = 0;
  for (const tableName of coldTables) {
    const bytes = sizeByTable.get(tableName) ?? 0;
    coldTableSizes[tableName] = bytes;
    coldEstimatedBytes += bytes;
  }

  const existingConfigSet = new Set(configTables);
  const installedConfigGroups = {};
  for (const [moduleKey, groupTables] of Object.entries(CONFIG_TABLE_GROUPS)) {
    const present = groupTables.filter((t) => existingConfigSet.has(t));
    if (present.length > 0) {
      installedConfigGroups[moduleKey] = present;
    }
  }

  const suggestedPgDumpArgs = [
    '--format=custom',
    '--compress=6',
    '--no-owner',
    '--no-privileges',
    ...configTables.map((t) => `--table=public.${t}`),
    ...coldTables.map((t) => `--exclude-table=public.${t}*`),
  ];

  return {
    projectId: projectId ? String(projectId).trim() : null,
    generatedAtMs: Date.now(),
    totalRuntimeTables: existingTables.length,
    totalEstimatedBytes: configEstimatedBytes + coldEstimatedBytes,
    configBackup: {
      tables: configTables,
      estimatedBytes: configEstimatedBytes,
      suggestedPgDumpArgs,
      tableGroups: installedConfigGroups,
      tableSizes: configTableSizes,
    },
    coldArchive: {
      tables: coldTables,
      estimatedBytes: coldEstimatedBytes,
      strategy: 'partition_chunk_copy_to_cold_object_storage',
      strategyDetails: {
        mode: 'split_cold_archive',
        exportMethod: 'per-partition COPY / compressed chunk archive (Parquet or gzip CSV/SQL)',
        retentionNote:
          'Archive closed historian chunks and hash-chained event_log partitions independently from fast config backups.',
      },
      tableSizes: coldTableSizes,
    },
  };
}
