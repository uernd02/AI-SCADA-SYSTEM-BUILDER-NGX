/**
 * Telemetry Layer Port Contracts:
 * - `mod_realtime` (1 table): live tag value snapshots
 * - `mod_historian` (8 tables): storage policies, hierarchy assignments, hypertable samples, rollups, retention
 * - `mod_trends` (2 tables): trend groups and trend pen definitions
 *
 * Pure JS — zero external dependencies.
 */

import { assertPortImplementation, createPortAsserter } from './dbPort.mjs';

export { assertPortImplementation };

export const REALTIME_PORT_METHODS = Object.freeze([
  'upsertTagValue',
  'upsertTagValuesBatch',
  'getTagValue',
  'getTagValuesByTagIds',
  'listProjectTagValues',
]);

export const HISTORIAN_POLICY_PORT_METHODS = Object.freeze([
  'createPolicy',
  'getPolicyById',
  'listPolicies',
  'updatePolicy',
  'deletePolicy',
  'assignPolicy',
  'unassignPolicy',
  'listAssignments',
]);

export const HISTORIAN_DATA_PORT_METHODS = Object.freeze([
  'insertSamplesBatch',
  'queryRawSamples',
  'queryAggregatedSamples',
  'getLatestSamples',
  'getRetentionStatus',
  'pruneExpiredSamples',
]);

export const TREND_PORT_METHODS = Object.freeze([
  'createTrendGroup',
  'getTrendGroupById',
  'listTrendGroups',
  'updateTrendGroup',
  'deleteTrendGroup',
  'setTrendPens',
  'listTrendPens',
]);

/**
 * @typedef {object} RealtimePort
 * @property {(sample: { projectId: string, tagId: string, valueNum?: number | null, valueText?: string | null, valueBool?: boolean | null, valueJson?: unknown, statusCode: number, tsMs: number }) => Promise<Record<string, unknown>>} upsertTagValue
 * @property {(samples: Array<Record<string, unknown>>) => Promise<number>} upsertTagValuesBatch
 * @property {(projectId: string, tagId: string) => Promise<Record<string, unknown> | null>} getTagValue
 * @property {(projectId: string, tagIds: string[]) => Promise<Array<Record<string, unknown>>>} getTagValuesByTagIds
 * @property {(projectId: string, filter?: { deviceId?: string, qualityBadOnly?: boolean }) => Promise<Array<Record<string, unknown>>>} listProjectTagValues
 */

/**
 * @typedef {object} HistorianPolicyPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createPolicy
 * @property {(policyId: string) => Promise<Record<string, unknown> | null>} getPolicyById
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listPolicies
 * @property {(policyId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updatePolicy
 * @property {(policyId: string) => Promise<boolean>} deletePolicy
 * @property {(input: { projectId: string, policyId: string, targetType: string, targetId: string }) => Promise<Record<string, unknown>>} assignPolicy
 * @property {(assignmentId: string) => Promise<boolean>} unassignPolicy
 * @property {(projectId: string, filter?: { targetType?: string, targetId?: string }) => Promise<Array<Record<string, unknown>>>} listAssignments
 */

/**
 * @typedef {object} HistorianDataPort
 * @property {(samples: Array<Record<string, unknown>>) => Promise<number>} insertSamplesBatch
 * @property {(query: { projectId: string, tagIds: string[], fromMs: number, toMs: number, limit?: number }) => Promise<Array<Record<string, unknown>>>} queryRawSamples
 * @property {(query: { projectId: string, tagIds: string[], fromMs: number, toMs: number, bucketMs: number }) => Promise<Array<Record<string, unknown>>>} queryAggregatedSamples
 * @property {(projectId: string, tagIds: string[]) => Promise<Array<Record<string, unknown>>>} getLatestSamples
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} getRetentionStatus
 * @property {(projectId: string, cutoffMs: number) => Promise<{ deletedCount: number }>} pruneExpiredSamples
 */

/**
 * @typedef {object} TrendPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createTrendGroup
 * @property {(trendGroupId: string) => Promise<Record<string, unknown> | null>} getTrendGroupById
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listTrendGroups
 * @property {(trendGroupId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateTrendGroup
 * @property {(trendGroupId: string) => Promise<boolean>} deleteTrendGroup
 * @property {(trendGroupId: string, pens: Array<Record<string, unknown>>) => Promise<Array<Record<string, unknown>>>} setTrendPens
 * @property {(trendGroupId: string) => Promise<Array<Record<string, unknown>>>} listTrendPens
 */

export const assertRealtimePort = createPortAsserter(REALTIME_PORT_METHODS, 'RealtimePort');
export const assertHistorianPolicyPort = createPortAsserter(HISTORIAN_POLICY_PORT_METHODS, 'HistorianPolicyPort');
export const assertHistorianDataPort = createPortAsserter(HISTORIAN_DATA_PORT_METHODS, 'HistorianDataPort');
export const assertTrendPort = createPortAsserter(TREND_PORT_METHODS, 'TrendPort');
