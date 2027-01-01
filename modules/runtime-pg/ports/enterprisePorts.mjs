/**
 * Enterprise Layer Port Contracts:
 * - `mod_ngx_ai` (4 tables): AI insights, control/config proposals, model runs, context snapshots
 * - `mod_integrations` (3 tables): external connectors, webhooks, delivery outbox queue
 * - `mod_redundancy` (2 tables): cluster node heartbeats/leader election, failover audit events
 *
 * Pure JS — zero external dependencies.
 */

import { assertPortImplementation, createPortAsserter } from './dbPort.mjs';

export { assertPortImplementation };

export const NGX_AI_PORT_METHODS = Object.freeze([
  'createInsight',
  'listInsights',
  'acknowledgeInsight',
  'createProposal',
  'getProposalById',
  'listProposals',
  'updateProposalStatus',
  'recordModelRun',
  'listModelRuns',
  'saveContextSnapshot',
]);

export const INTEGRATION_PORT_METHODS = Object.freeze([
  'createConnector',
  'getConnectorById',
  'listConnectors',
  'updateConnector',
  'deleteConnector',
  'createWebhook',
  'listWebhooks',
  'enqueueDelivery',
  'updateDeliveryStatus',
  'listPendingDeliveries',
]);

export const REDUNDANCY_PORT_METHODS = Object.freeze([
  'upsertNodeHeartbeat',
  'listClusterNodes',
  'getActiveLeader',
  'tryAcquireLeadership',
  'renewLeadership',
  'recordFailoverEvent',
  'listFailoverEvents',
]);

/**
 * @typedef {object} NgxAiPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createInsight
 * @property {(projectId: string, filter?: { severity?: string, acknowledged?: boolean, limit?: number }) => Promise<Array<Record<string, unknown>>>} listInsights
 * @property {(insightId: string, userId: string) => Promise<Record<string, unknown> | null>} acknowledgeInsight
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createProposal
 * @property {(proposalId: string) => Promise<Record<string, unknown> | null>} getProposalById
 * @property {(projectId: string, filter?: { status?: string, limit?: number }) => Promise<Array<Record<string, unknown>>>} listProposals
 * @property {(proposalId: string, statusPatch: { status: string, reviewerUserId?: string, reason?: string }) => Promise<Record<string, unknown> | null>} updateProposalStatus
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} recordModelRun
 * @property {(projectId: string, filter?: { limit?: number }) => Promise<Array<Record<string, unknown>>>} listModelRuns
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} saveContextSnapshot
 */

/**
 * @typedef {object} IntegrationPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createConnector
 * @property {(connectorId: string) => Promise<Record<string, unknown> | null>} getConnectorById
 * @property {(projectId: string, filter?: { kind?: string, enabledOnly?: boolean }) => Promise<Array<Record<string, unknown>>>} listConnectors
 * @property {(connectorId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateConnector
 * @property {(connectorId: string) => Promise<boolean>} deleteConnector
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createWebhook
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listWebhooks
 * @property {(delivery: Record<string, unknown>) => Promise<Record<string, unknown>>} enqueueDelivery
 * @property {(deliveryId: string, patch: { status: string, attempts?: number, lastError?: string | null, nextAttemptMs?: number | null }) => Promise<Record<string, unknown> | null>} updateDeliveryStatus
 * @property {(projectId: string, nowMs: number, limit?: number) => Promise<Array<Record<string, unknown>>>} listPendingDeliveries
 */

/**
 * @typedef {object} RedundancyPort
 * @property {(node: { projectId: string, nodeId: string, role?: string, status: string, heartbeatMs: number, metadataJson?: Record<string, unknown> }) => Promise<Record<string, unknown>>} upsertNodeHeartbeat
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listClusterNodes
 * @property {(projectId: string) => Promise<Record<string, unknown> | null>} getActiveLeader
 * @property {(projectId: string, nodeId: string, leaseMs: number, nowMs: number) => Promise<{ acquired: boolean, term: number }>} tryAcquireLeadership
 * @property {(projectId: string, nodeId: string, leaseMs: number, nowMs: number) => Promise<boolean>} renewLeadership
 * @property {(event: Record<string, unknown>) => Promise<Record<string, unknown>>} recordFailoverEvent
 * @property {(projectId: string, limit?: number) => Promise<Array<Record<string, unknown>>>} listFailoverEvents
 */

export const assertNgxAiPort = createPortAsserter(NGX_AI_PORT_METHODS, 'NgxAiPort');
export const assertIntegrationPort = createPortAsserter(INTEGRATION_PORT_METHODS, 'IntegrationPort');
export const assertRedundancyPort = createPortAsserter(REDUNDANCY_PORT_METHODS, 'RedundancyPort');
