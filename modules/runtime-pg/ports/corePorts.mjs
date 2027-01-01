/**
 * Core Layer Port Contracts (`core` — 17 tables):
 * Projects, Module Registry, ISA-95 Asset Hierarchy, Devices & Endpoints,
 * Tags, and Custom Fields.
 *
 * Pure JS — zero external dependencies.
 */

import { assertPortImplementation, createPortAsserter } from './dbPort.mjs';

export { assertPortImplementation };

export const PROJECT_PORT_METHODS = Object.freeze([
  'createProject',
  'getProjectById',
  'getProjectByKey',
  'listProjects',
  'updateProject',
  'archiveProject',
]);

export const MODULE_REGISTRY_PORT_METHODS = Object.freeze([
  'listProjectModules',
  'getProjectModule',
  'setModuleStatus',
  'enableModule',
  'disableModule',
]);

export const ASSET_NODE_PORT_METHODS = Object.freeze([
  'createAssetNode',
  'getAssetNodeById',
  'listAssetNodes',
  'getAssetAncestry',
  'updateAssetNode',
  'deleteAssetNode',
]);

export const DEVICE_PORT_METHODS = Object.freeze([
  'createDevice',
  'getDeviceById',
  'getDeviceByKey',
  'listDevices',
  'updateDevice',
  'deleteDevice',
  'upsertDeviceEndpoint',
]);

export const TAG_PORT_METHODS = Object.freeze([
  'createTag',
  'getTagById',
  'getTagByKey',
  'listTags',
  'updateTag',
  'deleteTag',
  'bulkUpsertTags',
]);

export const CUSTOM_FIELD_PORT_METHODS = Object.freeze([
  'createFieldDef',
  'listFieldDefs',
  'deleteFieldDef',
  'setFieldValue',
  'getFieldValues',
  'listEntityFieldValues',
]);

/**
 * @typedef {object} ProjectPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createProject
 * @property {(projectId: string) => Promise<Record<string, unknown> | null>} getProjectById
 * @property {(projectKey: string) => Promise<Record<string, unknown> | null>} getProjectByKey
 * @property {(filter?: { status?: string, limit?: number, offset?: number }) => Promise<Array<Record<string, unknown>>>} listProjects
 * @property {(projectId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateProject
 * @property {(projectId: string) => Promise<boolean>} archiveProject
 */

/**
 * @typedef {object} ModuleRegistryPort
 * @property {(projectId: string) => Promise<Array<Record<string, unknown>>>} listProjectModules
 * @property {(projectId: string, moduleKey: string) => Promise<Record<string, unknown> | null>} getProjectModule
 * @property {(projectId: string, moduleKey: string, status: string, meta?: Record<string, unknown>) => Promise<Record<string, unknown>>} setModuleStatus
 * @property {(projectId: string, moduleKey: string, grant?: Record<string, unknown>) => Promise<Record<string, unknown>>} enableModule
 * @property {(projectId: string, moduleKey: string) => Promise<Record<string, unknown>>} disableModule
 */

/**
 * @typedef {object} AssetNodePort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createAssetNode
 * @property {(nodeId: string) => Promise<Record<string, unknown> | null>} getAssetNodeById
 * @property {(projectId: string, filter?: { parentId?: string | null, nodeType?: string }) => Promise<Array<Record<string, unknown>>>} listAssetNodes
 * @property {(nodeId: string) => Promise<string[]>} getAssetAncestry Ordered deepest leaf -> root site.
 * @property {(nodeId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateAssetNode
 * @property {(nodeId: string) => Promise<boolean>} deleteAssetNode
 */

/**
 * @typedef {object} DevicePort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createDevice
 * @property {(deviceId: string) => Promise<Record<string, unknown> | null>} getDeviceById
 * @property {(projectId: string, deviceKey: string) => Promise<Record<string, unknown> | null>} getDeviceByKey
 * @property {(projectId: string, filter?: { assetNodeId?: string, transportKind?: string }) => Promise<Array<Record<string, unknown>>>} listDevices
 * @property {(deviceId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateDevice
 * @property {(deviceId: string) => Promise<boolean>} deleteDevice
 * @property {(deviceId: string, transportKind: string, endpoint: Record<string, unknown>) => Promise<Record<string, unknown>>} upsertDeviceEndpoint
 */

/**
 * @typedef {object} TagPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createTag
 * @property {(tagId: string) => Promise<Record<string, unknown> | null>} getTagById
 * @property {(projectId: string, tagKey: string) => Promise<Record<string, unknown> | null>} getTagByKey
 * @property {(projectId: string, filter?: { deviceId?: string, assetNodeId?: string, accessMode?: string }) => Promise<Array<Record<string, unknown>>>} listTags
 * @property {(tagId: string, patch: Record<string, unknown>) => Promise<Record<string, unknown> | null>} updateTag
 * @property {(tagId: string) => Promise<boolean>} deleteTag
 * @property {(projectId: string, tags: Array<Record<string, unknown>>) => Promise<Array<Record<string, unknown>>>} bulkUpsertTags
 */

/**
 * @typedef {object} CustomFieldPort
 * @property {(input: Record<string, unknown>) => Promise<Record<string, unknown>>} createFieldDef
 * @property {(projectId: string, entityType?: string) => Promise<Array<Record<string, unknown>>>} listFieldDefs
 * @property {(fieldDefId: string) => Promise<boolean>} deleteFieldDef
 * @property {(input: { projectId: string, fieldDefId: string, entityId: string, value: unknown }) => Promise<Record<string, unknown>>} setFieldValue
 * @property {(projectId: string, entityType: string, entityId: string) => Promise<Record<string, unknown>>} getFieldValues
 * @property {(projectId: string, entityType: string, entityIds: string[]) => Promise<Record<string, Record<string, unknown>>>} listEntityFieldValues
 */

export const assertProjectPort = createPortAsserter(PROJECT_PORT_METHODS, 'ProjectPort');
export const assertModuleRegistryPort = createPortAsserter(MODULE_REGISTRY_PORT_METHODS, 'ModuleRegistryPort');
export const assertAssetNodePort = createPortAsserter(ASSET_NODE_PORT_METHODS, 'AssetNodePort');
export const assertDevicePort = createPortAsserter(DEVICE_PORT_METHODS, 'DevicePort');
export const assertTagPort = createPortAsserter(TAG_PORT_METHODS, 'TagPort');
export const assertCustomFieldPort = createPortAsserter(CUSTOM_FIELD_PORT_METHODS, 'CustomFieldPort');
