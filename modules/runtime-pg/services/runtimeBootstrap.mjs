/**
 * Opt-In PostgreSQL 16 + TimescaleDB Runnable Runtime Bootstrap.
 *
 * Dynamically provisions `core` plus ONLY the requested `enabledModules`,
 * initializes ONLY the corresponding enabled repositories and background
 * workers, wires dynamic report contributors when `mod_reports` is enabled,
 * and ensures clean, idempotent shutdown without leaking pools or timers.
 */

import { deriveKeyFromSecret, generateUuidV7 } from '../domain/security.mjs';
import { createBatchHistorianWriter } from '../infrastructure/batchHistorianWriter.mjs';
import { listRuntimeTables, runDynamicMigrations } from '../infrastructure/migrationRunner.mjs';
import { createPgPool } from '../infrastructure/pgPool.mjs';
import { createSequentialAuditWriter } from '../infrastructure/sequentialAuditWriter.mjs';
import { createDesignRepo } from '../repositories/automation/designRepo.mjs';
import { createRecipeRepo } from '../repositories/automation/recipeRepo.mjs';
import { createSchedulerRepo } from '../repositories/automation/schedulerRepo.mjs';
import { createCoreRepositories } from '../repositories/core/index.mjs';
import { createIntegrationRepo } from '../repositories/enterprise/integrationRepo.mjs';
import { createNgxAiRepo } from '../repositories/enterprise/ngxAiRepo.mjs';
import { createRedundancyRepo } from '../repositories/enterprise/redundancyRepo.mjs';
import { createReportRepo } from '../repositories/enterprise/reportRepo.mjs';
import { createAlarmRepo } from '../repositories/ops/alarmRepo.mjs';
import { createAuthRepo } from '../repositories/ops/authRepo.mjs';
import { createEventLogRepo } from '../repositories/ops/eventLogRepo.mjs';
import { createHistorianRepo } from '../repositories/telemetry/historianRepo.mjs';
import { createRealtimeRepo } from '../repositories/telemetry/realtimeRepo.mjs';
import { createTrendRepo } from '../repositories/telemetry/trendRepo.mjs';
import { buildBackupPlan } from './backupPlanner.mjs';
import { createHistorianPolicyEngine } from './historianPolicyEngine.mjs';
import { createReportContributorRegistry } from './reportContributorRegistry.mjs';

/**
 * Bootstraps an opt-in PostgreSQL 16 + TimescaleDB runnable SCADA runtime.
 *
 * @param {object} [options]
 * @param {object} [options.pgConfig]
 * @param {object | null} [options.db=null]
 * @param {string} [options.projectId]
 * @param {string} [options.projectSlug]
 * @param {string} [options.projectName='MERGE Runnable Project']
 * @param {string} [options.timezone='UTC']
 * @param {string[]} [options.enabledModules=[]]
 * @param {Function | Map | Buffer | Uint8Array | Record<number, Buffer> | null} [options.getEncryptionKey=null]
 * @param {number} [options.flushIntervalMs=500]
 * @param {number} [options.auditFlushIntervalMs=150]
 * @param {string} [options.migrationsRoot]
 */
export async function createPgRunnableRuntime({
  pgConfig,
  db = null,
  projectId,
  projectSlug,
  projectName = 'MERGE Runnable Project',
  timezone = 'UTC',
  enabledModules = [],
  getEncryptionKey = null,
  flushIntervalMs = 500,
  auditFlushIntervalMs = 150,
  migrationsRoot,
} = {}) {
  const resolvedProjectId =
    projectId !== undefined && projectId !== null && String(projectId).trim() !== ''
      ? String(projectId).trim()
      : generateUuidV7();
  const resolvedProjectSlug =
    projectSlug !== undefined && projectSlug !== null && String(projectSlug).trim() !== ''
      ? String(projectSlug).trim()
      : resolvedProjectId;

  const ownsPool = !db;
  const pool = db || createPgPool(pgConfig);

  let auditWriter = null;
  let historianWriter = null;
  let historianEngine = null;
  let reportRegistry = null;

  try {
    const migrationResult = await runDynamicMigrations(pool, {
      projectId: resolvedProjectId,
      projectSlug: resolvedProjectSlug,
      projectName,
      timezone,
      enabledModules,
      ...(migrationsRoot !== undefined ? { migrationsRoot } : {}),
    });

    const tables = await listRuntimeTables(pool);
    const enabledSet = new Set(migrationResult.enabledModules);

    // Core kernel repositories are always initialized.
    const core = createCoreRepositories(pool);
    const repos = { core };

    // 1. Tamper-evident sequential audit writer (`mod_events`)
    // Created BEFORE repos so createEventLogRepo shares the single in-process hash-chain cache.
    if (enabledSet.has('mod_events')) {
      auditWriter = createSequentialAuditWriter(pool, {
        flushIntervalMs: auditFlushIntervalMs,
      });
      auditWriter.start();
    }

    // 2. Telemetry layer (`mod_realtime`, `mod_historian`, `mod_trends`)
    if (enabledSet.has('mod_realtime')) {
      repos.realtime = createRealtimeRepo(pool);
    }

    if (enabledSet.has('mod_historian')) {
      repos.historian = createHistorianRepo(pool);
      historianWriter = createBatchHistorianWriter(pool, { flushIntervalMs });
      historianWriter.start();
      historianEngine = createHistorianPolicyEngine({ writer: historianWriter });
    }

    if (enabledSet.has('mod_trends')) {
      repos.trends = createTrendRepo(pool);
    }

    // 3. Operations layer (`mod_alarms`, `mod_events`, `mod_auth`)
    if (enabledSet.has('mod_alarms')) {
      repos.alarms = createAlarmRepo(pool);
    }

    if (enabledSet.has('mod_events')) {
      repos.events = createEventLogRepo(pool, { auditWriter });
    }

    if (enabledSet.has('mod_auth')) {
      repos.auth = createAuthRepo(pool);
    }

    // 4. Automation layer (`mod_design`, `mod_recipes`, `mod_scheduler`)
    if (enabledSet.has('mod_design')) {
      repos.design = createDesignRepo(pool);
    }

    if (enabledSet.has('mod_recipes')) {
      repos.recipes = createRecipeRepo(pool);
    }

    if (enabledSet.has('mod_scheduler')) {
      repos.scheduler = createSchedulerRepo(pool);
    }

    // 5. Enterprise layer (`mod_reports`, `mod_ngx_ai`, `mod_integrations`, `mod_redundancy`)
    const resolvedEncryptionKey =
      getEncryptionKey ||
      (process.env.RUNTIME_ENCRYPTION_MASTER_KEY
        ? () => deriveKeyFromSecret(process.env.RUNTIME_ENCRYPTION_MASTER_KEY)
        : null);
    const enterpriseOpts = { getEncryptionKey: resolvedEncryptionKey };

    if (enabledSet.has('mod_reports')) {
      repos.reports = createReportRepo(pool);
    }

    if (enabledSet.has('mod_ngx_ai')) {
      repos.ngxAi = createNgxAiRepo(pool, enterpriseOpts);
    }

    if (enabledSet.has('mod_integrations')) {
      repos.integrations = createIntegrationRepo(pool, enterpriseOpts);
    }

    if (enabledSet.has('mod_redundancy')) {
      repos.redundancy = createRedundancyRepo(pool);
    }

    // 6. Dynamic Report Contributor Registry (`mod_reports`)
    // Registers contributors ONLY for enabled optional modules — zero cross-module FKs.
    if (enabledSet.has('mod_reports')) {
      reportRegistry = createReportContributorRegistry();

      if (enabledSet.has('mod_historian')) {
        reportRegistry.registerContributor('mod_historian', {
          sectionKey: 'historian',
          title: 'Historian Telemetry Summary',
          collectSectionFn: async ({ projectId: pid, fromMs, toMs }) => {
            const [tags, policies, qualityGaps] = await Promise.all([
              core.tags.listTags(pid),
              repos.historian.listPolicies(pid),
              repos.historian.queryQualityGaps({ projectId: pid, fromMs, toMs }),
            ]);
            const tagIds = tags.map((tag) => tag.tagId);
            const series = await repos.historian.querySeriesAutoResolution({
              tagIds,
              fromMs,
              toMs,
            });
            return {
              tagCount: tagIds.length,
              policyCount: policies.length,
              resolution: series.resolution,
              sampleCount: series.rows.length,
              qualityGapCount: qualityGaps.length,
              qualityGaps,
              series: series.rows,
            };
          },
        });
      }

      if (enabledSet.has('mod_alarms')) {
        reportRegistry.registerContributor('mod_alarms', {
          sectionKey: 'alarms',
          title: 'ISA-18.2 Alarm Summary',
          collectSectionFn: async ({ projectId: pid, fromMs, toMs }) => {
            const [activeAlarms, events] = await Promise.all([
              repos.alarms.listActiveAlarms(pid),
              repos.alarms.listAlarmEvents({ projectId: pid, fromMs, toMs }),
            ]);
            return {
              activeCount: activeAlarms.length,
              eventCount: events.length,
              activeAlarms,
              events,
            };
          },
        });
      }

      if (enabledSet.has('mod_events')) {
        reportRegistry.registerContributor('mod_events', {
          sectionKey: 'events',
          title: 'Tamper-Evident Audit Events',
          collectSectionFn: async ({ projectId: pid, fromMs, toMs }) => {
            const events = await repos.events.queryEvents({
              projectId: pid,
              fromMs,
              toMs,
            });
            return {
              eventCount: events.length,
              events,
            };
          },
        });
      }

      if (enabledSet.has('mod_scheduler')) {
        reportRegistry.registerContributor('mod_scheduler', {
          sectionKey: 'scheduler',
          title: 'Safety Scheduler Executions',
          collectSectionFn: async ({ projectId: pid, fromMs, toMs }) => {
            const [jobs, runs] = await Promise.all([
              repos.scheduler.listJobs(pid),
              repos.scheduler.listRuns({ projectId: pid, fromMs, toMs }),
            ]);
            return {
              jobCount: jobs.length,
              runCount: runs.length,
              jobs,
              runs,
            };
          },
        });
      }
    }

    /**
     * Reloads historian storage policies & assignments from PostgreSQL into the
     * in-memory `historianEngine`.
     */
    async function reloadHistorianPolicies() {
      if (!historianEngine || !repos.historian) {
        return { loaded: false, policies: 0, assignments: 0 };
      }

      const [policies, assignments] = await Promise.all([
        repos.historian.listPolicies(resolvedProjectId),
        repos.historian.listPolicyAssignments(resolvedProjectId),
      ]);
      historianEngine.updatePolicies(policies, assignments);

      return {
        loaded: true,
        policies: policies.length,
        assignments: assignments.length,
      };
    }

    // Hydrate persisted historian policies immediately when mod_historian is enabled.
    if (historianEngine && repos.historian) {
      await reloadHistorianPolicies();
    }

    /**
     * Ingests a live tag tick into the historian policy engine when `mod_historian`
     * is enabled. Returns `{ archived: false }` cleanly without throwing when
     * `mod_historian` is not installed.
     */
    function ingestLiveTick(tick) {
      if (!historianEngine) {
        return { archived: false, reason: 'mod_historian_not_enabled' };
      }
      const enrichedTick =
        tick && typeof tick === 'object'
          ? {
              projectId: tick.projectId ?? tick.project_id ?? resolvedProjectId,
              ...tick,
            }
          : tick;
      const result = historianEngine.ingestLiveTick(enrichedTick);
      return {
        archived: Boolean(result?.accepted),
        ...result,
      };
    }

    /**
     * Appends a tamper-evident audit event when `mod_events` is enabled.
     * Returns `null` cleanly when `mod_events` is not installed.
     */
    async function emitAudit(event) {
      if (!auditWriter) {
        return null;
      }
      return auditWriter.appendEvent({
        projectId: resolvedProjectId,
        ...event,
      });
    }

    /**
     * Builds a combined report across enabled report contributors (`mod_reports`).
     */
    async function buildFinalReport({ fromMs, toMs, requestedModules } = {}) {
      if (!reportRegistry) {
        const err = new Error(
          "Cannot build final report: 'mod_reports' is not enabled in this runtime.",
        );
        err.code = 'MODULE_NOT_ENABLED';
        throw err;
      }
      return reportRegistry.buildCombinedReport({
        projectId: resolvedProjectId,
        fromMs,
        toMs,
        requestedModules,
      });
    }

    /**
     * Produces a Guardrail #7 split config-backup vs cold-archive plan.
     */
    function getBackupPlan() {
      return buildBackupPlan(pool, { projectId: resolvedProjectId });
    }

    /**
     * Reports database connectivity, TimescaleDB capabilities, enabled modules,
     * table count, and historian metrics.
     */
    async function health() {
      let dbHealth;
      if (typeof pool.healthCheck === 'function') {
        dbHealth = await pool.healthCheck();
      } else {
        const startMs = Date.now();
        try {
          const res = await pool.query(
            'SELECT version() AS server_version, current_database() AS database',
          );
          const row = res.rows[0] || {};
          dbHealth = {
            ok: true,
            serverVersion: row.server_version || null,
            database: row.database || null,
            latencyMs: Date.now() - startMs,
          };
        } catch (err) {
          dbHealth = {
            ok: false,
            serverVersion: null,
            database: null,
            latencyMs: Date.now() - startMs,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }

      let tableCount = tables.length;
      if (dbHealth.ok) {
        try {
          const currentTables = await listRuntimeTables(pool);
          tableCount = currentTables.length;
        } catch {
          tableCount = tables.length;
        }
      }

      const historianMetrics =
        historianWriter && historianEngine
          ? {
              writer: historianWriter.getMetrics(),
              engine: historianEngine.getMetrics(),
            }
          : null;

      return {
        ok: Boolean(dbHealth.ok),
        projectId: resolvedProjectId,
        projectSlug: resolvedProjectSlug,
        db: dbHealth,
        capabilities: migrationResult.capabilities,
        enabledModules: [...migrationResult.enabledModules],
        tableCount,
        historianMetrics,
      };
    }

    let shutdownPromise = null;

    /**
     * Idempotently flushes open historian windows, stops background writers,
     * and closes the PostgreSQL pool if owned by this runtime.
     */
    function shutdown() {
      if (shutdownPromise) {
        return shutdownPromise;
      }

      shutdownPromise = (async () => {
        const errors = [];

        if (historianEngine) {
          try {
            historianEngine.flushOpenWindows();
          } catch (err) {
            errors.push(err);
          }
        }

        if (historianWriter) {
          try {
            await historianWriter.stop();
          } catch (err) {
            errors.push(err);
          }
        }

        if (auditWriter) {
          try {
            await auditWriter.stop();
          } catch (err) {
            errors.push(err);
          }
        }

        if (ownsPool && typeof pool.close === 'function') {
          try {
            await pool.close();
          } catch (err) {
            errors.push(err);
          }
        }

        if (errors.length > 0) {
          throw errors[0];
        }
      })();

      return shutdownPromise;
    }

    return {
      projectId: resolvedProjectId,
      projectSlug: resolvedProjectSlug,
      db: pool,
      capabilities: migrationResult.capabilities,
      enabledModules: migrationResult.enabledModules,
      tables,
      repos,
      historianWriter,
      historianEngine,
      auditWriter,
      reportRegistry,
      reloadHistorianPolicies,
      ingestLiveTick,
      emitAudit,
      buildFinalReport,
      getBackupPlan,
      health,
      shutdown,
    };
  } catch (err) {
    if (historianWriter) {
      try {
        await historianWriter.stop();
      } catch {
        // Ignore secondary cleanup error during failed bootstrap.
      }
    }
    if (auditWriter) {
      try {
        await auditWriter.stop();
      } catch {
        // Ignore secondary cleanup error during failed bootstrap.
      }
    }
    if (ownsPool && typeof pool.close === 'function') {
      try {
        await pool.close();
      } catch {
        // Ignore secondary cleanup error during failed bootstrap.
      }
    }
    throw err;
  }
}
