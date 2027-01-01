/**
 * Operations Layer Port Contracts:
 * - `mod_alarms` (4 tables): ISA-18.2 alarm rules, active state, shelving/suppression, alarm history
 * - `mod_events` (1 table): tamper-evident hash-chained audit event log
 * - `mod_auth` (5 tables): users, roles, permissions, role assignments, sessions
 * - `mod_design` (4 tables): HMI screens, versions, reusable components, tag bindings
 *
 * Pure JS — zero external dependencies.
 */

import { assertPortImplementation, createPortAsserter } from './dbPort.mjs';

export { assertPortImplementation };

export const ALARM_PORT_METHODS = Object.freeze([
  'createAlarmRule',
  'getAlarmRuleById',
  'listAlarmRules',
  'updateAlarmRule',
  'deleteAlarmRule',
  'getActiveAlarms',
  'upsertAlarmState',
  'acknowledgeAlarm',
  'shelveAlarm',
  'unshelveAlarm',
  'appendAlarmHistory',
  'queryAlarmHistory',
]);

export const EVENT_LOG_PORT_METHODS = Object.freeze([
  'appendEvent',
  'getLatestEventHash',
  'queryEvents',
  'getEventsForChainVerification',
]);

export const AUTH_PORT_METHODS = Object.freeze([
  'createUser',
  'getUserById',
  'getUserByUsername',
  'listUsers',
  'updateUser',
  'assignRole',
  'listUserRoles',
  'listRolePermissions',
  'createSession',
  'getSessionByTokenHash',
  'revokeSession',
  'revokeUserSessions',
]);

export const DESIGN_PORT_METHODS = Object.freeze([
  'createScreen',
  'getScreenById',
  'listScreens',
  'updateScreen',
  'deleteScreen',
  'saveScreenVersion',
  'listScreenVersions',
  'upsertComponent',
  'listComponents',
  'upsertTagBindings',
  'listTagBindings',
]);

/**
 * @typedef {object} AlarmPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createAlarmRule
 * @property {(ruleId: string) => Promise<Record<string, unknown> | null>} getAlarmRuleById
 * @property {(projectId: string, filter?: { tagId?: string, priority?: string, enabledOnly?: boolean }) => Promise<Array<Record<string, unknown>>>} listAlarmRules
 * @property {(ruleId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateAlarmRule
 * @property {(ruleId: string) => Promise<boolean>} deleteAlarmRule
 * @property {(projectId: string, filter?: { state?: string, priority?: string }) => Promise<Array<Record<string, unknown>>>} getActiveAlarms
 * @property {(state: Record<string, unknown>) => Promise<Record<string, unknown>>} upsertAlarmState
 * @property {(alarmInstanceId: string, ack: { userId: string, comment?: string, ackedAtMs: number }) => Promise<Record<string, unknown> | null>} acknowledgeAlarm
 * @property {(alarmRuleId: string, shelve: { userId: string, reason: string, untilMs: number }) => Promise<Record<string, unknown>>} shelveAlarm
 * @property {(alarmRuleId: string, userId: string) => Promise<boolean>} unshelveAlarm
 * @property {(entry: Record<string, unknown>) => Promise<Record<string, unknown>>} appendAlarmHistory
 * @property {(query: { projectId: string, fromMs?: number, toMs?: number, tagId?: string, limit?: number }) => Promise<Array<Record<string, unknown>>>} queryAlarmHistory
 */

/**
 * @typedef {object} EventLogPort
 * @property {(eventRow: Record<string, unknown>) => Promise<Record<string, unknown>>} appendEvent
 * @property {(projectId: string) => Promise<string>} getLatestEventHash
 * @property {(query: { projectId: string, moduleKey?: string, category?: string, fromMs?: number, toMs?: number, limit?: number, offset?: number }) => Promise<Array<Record<string, unknown>>>} queryEvents
 * @property {(projectId: string, options?: { fromSeq?: number, limit?: number }) => Promise<Array<Record<string, unknown>>>} getEventsForChainVerification
 */

/**
 * @typedef {object} AuthPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createUser
 * @property {(userId: string) => Promise<Record<string, unknown> | null>} getUserById
 * @property {(projectId: string, username: string) => Promise<Record<string, unknown> | null>} getUserByUsername
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listUsers
 * @property {(userId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateUser
 * @property {(userId: string, roleId: string) => Promise<void>} assignRole
 * @property {(userId: string) => Promise<Array<Record<string, unknown>>>} listUserRoles
 * @property {(roleId: string) => Promise<string[]>} listRolePermissions
 * @property {(session: Record<string, unknown>) => Promise<Record<string, unknown>>} createSession
 * @property {(tokenHash: string) => Promise<Record<string, unknown> | null>} getSessionByTokenHash
 * @property {(sessionId: string) => Promise<boolean>} revokeSession
 * @property {(userId: string) => Promise<number>} revokeUserSessions
 */

/**
 * @typedef {object} DesignPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createScreen
 * @property {(screenId: string) => Promise<Record<string, unknown> | null>} getScreenById
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listScreens
 * @property {(screenId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateScreen
 * @property {(screenId: string) => Promise<boolean>} deleteScreen
 * @property {(screenId: string, version: Record<string, unknown>) => Promise<Record<string, unknown>>} saveScreenVersion
 * @property {(screenId: string) => Promise<Array<Record<string, unknown>>>} listScreenVersions
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} upsertComponent
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listComponents
 * @property {(screenId: string, bindings: Array<Record<string, unknown>>) => Promise<Array<Record<string, unknown>>>} upsertTagBindings
 * @property {(screenId: string) => Promise<Array<Record<string, unknown>>>} listTagBindings
 */

export const assertAlarmPort = createPortAsserter(ALARM_PORT_METHODS, 'AlarmPort');
export const assertEventLogPort = createPortAsserter(EVENT_LOG_PORT_METHODS, 'EventLogPort');
export const assertAuthPort = createPortAsserter(AUTH_PORT_METHODS, 'AuthPort');
export const assertDesignPort = createPortAsserter(DESIGN_PORT_METHODS, 'DesignPort');
