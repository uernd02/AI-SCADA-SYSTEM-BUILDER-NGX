/**
 * Automation Layer Port Contracts:
 * - `mod_recipes` (5 tables): recipes, versions, parameters, batch runs, step execution logs
 * - `mod_scheduler` (5 tables): schedules, triggers, job runs, distributed locks, misfire records
 * - `mod_reports` (3 tables): report templates, report runs, generated report artifacts
 *
 * Pure JS — zero external dependencies.
 */

import { assertPortImplementation, createPortAsserter } from './dbPort.mjs';

export { assertPortImplementation };

export const RECIPE_PORT_METHODS = Object.freeze([
  'createRecipe',
  'getRecipeById',
  'listRecipes',
  'updateRecipe',
  'deleteRecipe',
  'createRecipeVersion',
  'listRecipeVersions',
  'createBatchRun',
  'updateBatchRunStatus',
  'listBatchRuns',
  'recordStepExecution',
]);

export const SCHEDULER_PORT_METHODS = Object.freeze([
  'createSchedule',
  'getScheduleById',
  'listSchedules',
  'updateSchedule',
  'deleteSchedule',
  'listDueSchedules',
  'createJobRun',
  'updateJobRunStatus',
  'listJobRuns',
  'acquireScheduleLock',
  'releaseScheduleLock',
]);

export const REPORT_PORT_METHODS = Object.freeze([
  'createReportTemplate',
  'getReportTemplateById',
  'listReportTemplates',
  'updateReportTemplate',
  'deleteReportTemplate',
  'createReportRun',
  'updateReportRun',
  'listReportRuns',
  'getReportArtifact',
]);

/**
 * @typedef {object} RecipePort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createRecipe
 * @property {(recipeId: string) => Promise<Record<string, unknown> | null>} getRecipeById
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listRecipes
 * @property {(recipeId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateRecipe
 * @property {(recipeId: string) => Promise<boolean>} deleteRecipe
 * @property {(recipeId: string, version: Record<string, unknown>) => Promise<Record<string, unknown>>} createRecipeVersion
 * @property {(recipeId: string) => Promise<Array<Record<string, unknown>>>} listRecipeVersions
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createBatchRun
 * @property {(batchRunId: string, statusPatch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateBatchRunStatus
 * @property {(projectId: string, filter?: { recipeId?: string, status?: string, limit?: number }) => Promise<Array<Record<string, unknown>>>} listBatchRuns
 * @property {(batchRunId: string, step: Record<string, unknown>) => Promise<Record<string, unknown>>} recordStepExecution
 */

/**
 * @typedef {object} SchedulerPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createSchedule
 * @property {(scheduleId: string) => Promise<Record<string, unknown> | null>} getScheduleById
 * @property {(projectId: string, filter?: { enabledOnly?: boolean }) => Promise<Array<Record<string, unknown>>>} listSchedules
 * @property {(scheduleId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateSchedule
 * @property {(scheduleId: string) => Promise<boolean>} deleteSchedule
 * @property {(projectId: string, nowMs: number) => Promise<Array<Record<string, unknown>>>} listDueSchedules
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createJobRun
 * @property {(jobRunId: string, statusPatch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateJobRunStatus
 * @property {(projectId: string, filter?: { scheduleId?: string, limit?: number }) => Promise<Array<Record<string, unknown>>>} listJobRuns
 * @property {(scheduleId: string, ownerNodeId: string, leaseMs: number) => Promise<boolean>} acquireScheduleLock
 * @property {(scheduleId: string, ownerNodeId: string) => Promise<boolean>} releaseScheduleLock
 */

/**
 * @typedef {object} ReportPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createReportTemplate
 * @property {(templateId: string) => Promise<Record<string, unknown> | null>} getReportTemplateById
 * @property {(projectId: string, filter?: { reportKind?: string }) => Promise<Array<Record<string, unknown>>>} listReportTemplates
 * @property {(templateId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateReportTemplate
 * @property {(templateId: string) => Promise<boolean>} deleteReportTemplate
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createReportRun
 * @property {(runId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateReportRun
 * @property {(projectId: string, filter?: { templateId?: string, reportKind?: string, limit?: number }) => Promise<Array<Record<string, unknown>>>} listReportRuns
 * @property {(artifactId: string) => Promise<Record<string, unknown> | null>} getReportArtifact
 */

export const assertRecipePort = createPortAsserter(RECIPE_PORT_METHODS, 'RecipePort');
export const assertSchedulerPort = createPortAsserter(SCHEDULER_PORT_METHODS, 'SchedulerPort');
export const assertReportPort = createPortAsserter(REPORT_PORT_METHODS, 'ReportPort');
