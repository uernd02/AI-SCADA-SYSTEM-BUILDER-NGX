// Project-Device-Tag Sync Service — Clean Application Layer
// Coordinates AI prompt project creation, catalog profile point inspection,
// editable tag mapping generation, project-wide tag limit enforcement, and
// two-way atomic sync between `ngx_project_communication` (P2 Connectivity / Tags)
// and `ngx_project_device_configs` (Device Config) inside `data/ngx-projects.sqlite`.

import { randomUUID } from 'node:crypto';
import { runProjectsTransaction } from '../db/projectsDb.mjs';
import {
  createProject,
  getProject,
  getProjectCommunication,
  saveProjectCommunication,
  getProjectTagSummary,
} from '../db/projectRepository.mjs';
import {
  applyDeviceConfigChanges,
  upsertDeviceConfigFromComm,
  deleteDeviceConfigById,
  listDeviceConfigs,
} from '../db/deviceConfigRepository.mjs';
import {
  getCatalogOverview,
  getCatalogProfileDetail,
  getProtocolCatalogList,
} from '../../merge-sqlite-catalog.mjs';
import { mapCatalogPointToMapping } from '../../merge-comm-api.mjs';
import { analyzePromptWithAI } from './promptAnalyzer.service.mjs';
import {
  getDefaultConnectionParamsForProtocol,
  getProtocolLabel,
} from '../domain/promptRangeParser.mjs';
import {
  createSubScadaRow,
  deleteDeviceLinkBySubDevice,
  deleteDeviceLinksByMainDevice,
  listDeviceLinksByMain,
} from '../db/subScadaRepository.mjs';
import { syncMainDeviceUpdateToLinkedSubScadas } from './subScada.service.mjs';

export const AI_PROJ_SCOPE_PREFIX = 'ai-proj:';

const FORBIDDEN_TAG_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

function fail(message, status = 400, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeTagPrefix(value, fallback = 'Device') {
  const clean = String(value || fallback)
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

function resolveUniqueProfilePrefix({
  baseName,
  modelName,
  host,
  unitId,
  pointCodes,
  usedOtherTags,
}) {
  const nameClean = hasText(baseName) ? sanitizeTagPrefix(baseName, '').slice(0, 80) : '';
  const modelClean = sanitizeTagPrefix(modelName || 'Device', 'Device').slice(0, 80);
  const basePrefix = nameClean || modelClean;
  const hostClean = hasText(host) ? sanitizeTagPrefix(host, '').slice(0, 40) : '';
  const unitStr = unitId !== undefined && unitId !== null ? String(unitId).trim() : '';
  const unitClean = unitStr ? sanitizeTagPrefix(unitStr, '').slice(0, 16) : '';

  const collides = (prefix) => {
    if (!usedOtherTags || usedOtherTags.size === 0) return false;
    return pointCodes.some(code => usedOtherTags.has(`${prefix}.${code}`.slice(0, 140)));
  };

  if (!collides(basePrefix)) return basePrefix;

  const candidates = [];
  if (hostClean && unitClean) {
    candidates.push(`${basePrefix}_${hostClean}`);
    candidates.push(`${basePrefix}_S${unitClean}`);
    candidates.push(`${basePrefix}_${hostClean}_S${unitClean}`);
  } else if (hostClean) {
    candidates.push(`${basePrefix}_${hostClean}`);
  } else if (unitClean) {
    candidates.push(`${basePrefix}_S${unitClean}`);
  }

  for (const rawCand of candidates) {
    const cand = rawCand.slice(0, 96);
    if (!collides(cand)) return cand;
  }

  let n = 2;
  while (n < 10000) {
    const cand = `${basePrefix.slice(0, 90)}_${n}`;
    if (!collides(cand)) return cand;
    n += 1;
  }
  return basePrefix;
}

function validateCustomTagName(rawTag) {
  if (typeof rawTag !== 'string') {
    throw fail('Tag name must be a non-empty string.', 400);
  }
  const trimmed = rawTag.trim();
  if (
    !trimmed ||
    trimmed.length > 160 ||
    /[\x00-\x1f]/.test(trimmed) ||
    trimmed.split('.').some(seg => FORBIDDEN_TAG_SEGMENTS.has(seg))
  ) {
    throw fail('Invalid tag name: use 1-160 printable characters.', 400);
  }
  return trimmed;
}

function areaMatchesModbus(mappingArea, catalogMemoryArea) {
  const map = {
    holding_register: 'holding',
    input_register: 'input',
    coil: 'coil',
    discrete_input: 'discrete',
  };
  return Boolean(mappingArea) && mappingArea === (map[catalogMemoryArea] || catalogMemoryArea);
}

function formatHexAddress(pt) {
  if (pt?.modbus && Number.isFinite(Number(pt.modbus.wireAddress))) {
    return `0x${Number(pt.modbus.wireAddress).toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return pt?.nativeMapping?.displayAddress || pt?.displayAddress || '';
}

function lookupCatalogModelIdForProfile(profileId) {
  if (!profileId) return null;
  try {
    const overview = getCatalogOverview();
    const match = overview.entries.find(e => Number(e.profileId) === Number(profileId));
    return match?.modelId ?? null;
  } catch {
    return null;
  }
}

/**
 * Extract project ID from an `ai-proj:<projectId>` scope string, or `null` for non-AI scopes.
 * @param {unknown} scope
 * @returns {string | null}
 */
export function projectIdFromScope(scope) {
  if (typeof scope !== 'string' || !scope.startsWith(AI_PROJ_SCOPE_PREFIX)) {
    return null;
  }
  const id = scope.slice(AI_PROJ_SCOPE_PREFIX.length).trim();
  return id || null;
}

/**
 * Build the communication scope string for an AI Builder project ID.
 * @param {string} projectId
 * @returns {string}
 */
export function scopeForProjectId(projectId) {
  return `${AI_PROJ_SCOPE_PREFIX}${String(projectId || '').trim()}`;
}

/**
 * Analyze a user prompt with AI, create a new project in `ngx-projects.sqlite`,
 * and seed matching draft devices with identical UUIDs in BOTH
 * `ngx_project_device_configs` and `ngx_project_communication`.
 *
 * @param {object} params
 * @param {string} params.prompt
 * @param {object} params.providerManager
 * @param {string} [params.provider]
 * @param {string} [params.model]
 */
export async function createProjectFromPrompt({ prompt, providerManager, provider, model } = {}) {
  const catalogOverview = getCatalogOverview();
  let protocolCatalog = [];
  try {
    protocolCatalog = getProtocolCatalogList();
  } catch {
    protocolCatalog = [];
  }

  const analyzed = await analyzePromptWithAI({
    prompt,
    providerManager,
    providerOverride: provider,
    modelOverride: model,
    catalogOverview,
    protocolCatalog,
  });

  const typeSerialCounters = new Map();
  const sharedEntries = analyzed.devices.map(d => {
    const typeKey = String(d.deviceType || 'device').trim().toLowerCase();
    const serialIndex = (typeSerialCounters.get(typeKey) || 0) + 1;
    typeSerialCounters.set(typeKey, serialIndex);

    const connDefaults = d.protocol
      ? getDefaultConnectionParamsForProtocol(d.protocol, serialIndex)
      : {};

    return {
      id: randomUUID(),
      ...d,
      protocolLabel: d.protocol ? (d.protocolLabel || getProtocolLabel(d.protocol)) : '',
      connDefaults,
    };
  });

  const commDraftDevices = sharedEntries.map(d => ({
    ...d.connDefaults,
    id: d.id,
    name: d.name,
    deviceType: d.deviceType,
    catalogTypeId: d.catalogTypeId ?? null,
    brand: d.brand || '',
    model: d.model || '',
    modelId: d.modelId ?? null,
    profileId: d.profileId ?? null,
    protocol: d.protocol || '',
    protocolLabel: d.protocolLabel || '',
    configured: false,
  }));

  const configChanges = sharedEntries.map(d => {
    const defaults = d.connDefaults || {};
    const extraConnection = {};
    if (defaults.rack !== undefined) extraConnection.rack = defaults.rack;
    if (defaults.slot !== undefined) extraConnection.slot = defaults.slot;

    return {
      action: 'create',
      id: d.id,
      values: {
        device_name: d.name,
        device_type: d.deviceType || null,
        brand: d.brand ?? null,
        model: d.model ?? null,
        protocol: d.protocol ?? null,
        catalog_model_id: d.modelId ?? null,
        catalog_profile_id: d.profileId ?? null,
        baud_rate: defaults.baudRate ?? null,
        parity: defaults.parity ?? null,
        data_bits: defaults.dataBits ?? null,
        stop_bits: defaults.stopBits ?? null,
        slave_id: defaults.unitId ?? null,
        port: defaults.port ?? null,
        device_host: null,
        com_port: null,
        connection: extraConnection,
      },
    };
  });

  const subScadaNames = Array.isArray(analyzed.subScadas) ? analyzed.subScadas : [];

  const { project, deviceConfigs, createdSubScadas } = runProjectsTransaction(() => {
    const created = createProject({
      name: analyzed.projectName,
      type: analyzed.projectType,
      tagLimit: analyzed.tagLimit,
      state: {
        aiPrompt: prompt,
        verifiedSummary: analyzed.verifiedSummary,
        protocolAssignmentsSummary: analyzed.protocolAssignmentsSummary,
        aiMeta: analyzed.aiMeta,
      },
      communication: {
        version: 1,
        devices: commDraftDevices,
        mappings: [],
      },
    });

    const cfgResult = configChanges.length
      ? applyDeviceConfigChanges(created.id, { changes: configChanges })
      : listDeviceConfigs(created.id);

    const subRows = [];
    for (let idx = 0; idx < subScadaNames.length; idx += 1) {
      const subRow = createSubScadaRow(created.id, {
        name: subScadaNames[idx],
        type: analyzed.projectType,
        designMode: created.designMode,
        tagLimit: analyzed.tagLimit,
        order: idx,
      });
      subRows.push({
        id: subRow.id,
        name: subRow.name,
        parentProjectId: created.id,
        subScadaOrder: subRow.subScadaOrder,
        deviceCount: subRow.deviceCount,
        tagCount: subRow.tagCount,
      });
    }

    const freshProject = getProject(created.id);
    return {
      project: freshProject,
      deviceConfigs: cfgResult.devices,
      createdSubScadas: subRows,
    };
  });

  return {
    ok: true,
    project,
    devices: commDraftDevices,
    deviceConfigs,
    subScadas: createdSubScadas,
    protocolAssignmentsSummary: analyzed.protocolAssignmentsSummary,
    verifiedSummary: analyzed.verifiedSummary,
    aiMeta: analyzed.aiMeta,
  };
}

/**
 * Load all register/tag points for a catalog profile in the context of a specific project & device.
 * Marks already-saved points (`alreadySaved: true`) and preserves the user's edited `tagName`.
 *
 * @param {string} projectId
 * @param {{ profileId: number | string, deviceId?: string, deviceName?: string, host?: string, unitId?: string | number }} params
 */
export function getProfilePointsForDevice(
  projectId,
  { profileId, deviceId, deviceName, host, unitId } = {},
) {
  const pid = Number(profileId);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw fail('A valid numeric profileId query parameter is required.', 400);
  }

  const detail = getCatalogProfileDetail(pid);
  if (!detail) {
    throw fail(`Catalog profile #${pid} not found.`, 404);
  }

  const comm = getProjectCommunication(projectId);
  const summary = getProjectTagSummary(projectId);

  const cleanDeviceId = hasText(deviceId) ? deviceId.trim() : null;
  const device = cleanDeviceId ? comm.devices.find(d => d.id === cleanDeviceId) : null;
  const deviceMappings = cleanDeviceId
    ? comm.mappings.filter(m => m.deviceId === cleanDeviceId)
    : [];
  const otherDeviceMappings = cleanDeviceId
    ? comm.mappings.filter(m => m.deviceId !== cleanDeviceId)
    : comm.mappings;
  const usedOtherTags = new Set(otherDeviceMappings.map(m => m.tag));

  const resolvedName = hasText(deviceName)
    ? deviceName.trim()
    : (hasText(device?.name) ? device.name.trim() : '');
  const resolvedHost = hasText(host)
    ? host.trim()
    : (hasText(device?.host) ? device.host.trim() : '');
  const resolvedUnitId =
    unitId !== undefined && unitId !== null && String(unitId).trim() !== ''
      ? String(unitId).trim()
      : (device?.unitId !== undefined && device?.unitId !== null && String(device.unitId).trim() !== ''
          ? String(device.unitId).trim()
          : '');

  const pointCodes = detail.points.map(pt =>
    sanitizeTagPrefix(pt.pointCode || `PT_${pt.id}`, `PT_${pt.id}`),
  );
  const devPrefix = resolveUniqueProfilePrefix({
    baseName: resolvedName,
    modelName: detail.profile?.model_name || 'Device',
    host: resolvedHost,
    unitId: resolvedUnitId,
    pointCodes,
    usedOtherTags,
  });

  const reservedTags = new Set(usedOtherTags);

  const formattedPoints = detail.points.map((pt, idx) => {
    const pointCodeClean = pointCodes[idx];
    const baseTag = `${devPrefix}.${pointCodeClean}`.slice(0, 140);
    let defaultTagName = baseTag;
    let suffix = 2;
    while (reservedTags.has(defaultTagName)) {
      defaultTagName = `${baseTag.slice(0, 132)}_${suffix++}`.slice(0, 140);
    }

    const savedMapping = deviceMappings.find(m => {
      const mPointId = m.catalogPointId ?? m.profilePointId;
      if (mPointId !== undefined && mPointId !== null && String(mPointId) === String(pt.id)) {
        return true;
      }
      if (pt.modbus && m.address !== undefined && Number(m.address) === Number(pt.modbus.wireAddress)) {
        if (areaMatchesModbus(m.area, pt.modbus.memoryArea)) return true;
      }
      if (pt.pointCode && typeof m.tag === 'string') {
        if (m.tag.toLowerCase().endsWith(`.${String(pt.pointCode).toLowerCase()}`)) {
          return true;
        }
      }
      return false;
    });

    reservedTags.add(savedMapping ? savedMapping.tag : defaultTagName);

    const hexAddress = formatHexAddress(pt);
    const access = pt.readAllowed && pt.writeAllowed
      ? 'read-write'
      : pt.writeAllowed
        ? 'write'
        : 'read';

    return {
      rowIndex: pt.sourceRowNumber ?? (idx + 1),
      pointId: pt.id,
      pointCode: pt.pointCode,
      name: pt.name,
      defaultTagName,
      tagName: savedMapping ? savedMapping.tag : defaultTagName,
      hexAddress,
      offset: pt.offset ?? 0,
      wireAddress: pt.modbus ? Number(pt.modbus.wireAddress) : null,
      originalAddress: pt.modbus
        ? (pt.modbus.originalAddress ?? hexAddress)
        : (pt.nativeMapping?.displayAddress || pt.displayAddress || ''),
      dataType: pt.dataType,
      unit: pt.unit || '',
      memoryArea: pt.modbus
        ? pt.modbus.memoryArea
        : (pt.nativeMapping?.mappingFields?.area || ''),
      access,
      functionCode: pt.modbus
        ? (pt.modbus.readFunctionCode ?? pt.modbus.writeFunctionCode ?? null)
        : null,
      wordOrder: pt.modbus ? (pt.modbus.wordOrder || 'ABCD') : '',
      scale: pt.scale ?? 1,
      alreadySaved: Boolean(savedMapping),
    };
  });

  const currentDeviceTags = deviceMappings.length;
  const otherDevicesTags = Math.max(0, summary.totalTags - currentDeviceTags);

  return {
    ok: true,
    profile: detail.profile,
    points: formattedPoints,
    tagSummary: {
      tagLimit: summary.tagLimit,
      totalTags: summary.totalTags,
      otherDevicesTags,
      currentDeviceTags,
    },
  };
}

/**
 * Build a communication tag mapping from a catalog point by reusing `mapCatalogPointToMapping`
 * directly from `merge-comm-api.mjs` (zero duplication), with optional editable `customTagName`.
 *
 * @param {object} device
 * @param {object} point
 * @param {string} [customTagName]
 * @param {Set<string>} [existingTags]
 * @param {number} [seqIdx]
 */
export function buildCatalogMappingForDevice(
  device,
  point,
  customTagName,
  existingTags = new Set(),
  seqIdx = 0,
) {
  const safeDevice = {
    ...device,
    protocol: String(device?.protocol || ''),
  };
  const mapping = mapCatalogPointToMapping(safeDevice, point, existingTags, seqIdx);

  if (customTagName !== undefined && customTagName !== null && String(customTagName).trim() !== '') {
    const cleanTag = validateCustomTagName(String(customTagName));
    if (mapping.tag !== cleanTag) {
      existingTags.delete(mapping.tag);
      mapping.tag = cleanTag;
      existingTags.add(cleanTag);
    }
    mapping.displayName = cleanTag;
  }

  mapping.catalogPointId = Number(point.id);
  mapping.catalogProfileId =
    device?.profileId !== undefined && device?.profileId !== null && device?.profileId !== ''
      ? Number(device.profileId)
      : null;

  return mapping;
}

/**
 * Save a project device and its selected catalog tag mappings atomically:
 *  - Enforces project-wide `tagLimit` (throws 400 `TAG_LIMIT_EXCEEDED` on overflow)
 *  - Persists `{ version: 1, devices, mappings }` into `ngx_project_communication`
 *  - Syncs the saved device into `ngx_project_device_configs` via `upsertDeviceConfigFromComm`
 *
 * @param {string} projectId
 * @param {{
 *   device: object,
 *   selectedPoints?: Array<{ pointId?: number, id?: number, tagName?: string } | number>,
 *   replaceDeviceMappings?: boolean,
 * }} payload
 */
export function saveProjectDeviceWithTags(
  projectId,
  { device, selectedPoints, replaceDeviceMappings = true } = {},
) {
  if (!isPlainObject(device)) {
    throw fail('Device payload object is required.', 400);
  }

  const comm = getProjectCommunication(projectId);
  const summary = getProjectTagSummary(projectId);

  const deviceId = hasText(device.id) ? device.id.trim() : randomUUID();
  const existingDevice = comm.devices.find(d => d.id === deviceId) || null;

  const rawProfileId =
    device.profileId ?? device.catalog_profile_id ?? existingDevice?.profileId ?? null;
  const profileId =
    rawProfileId !== null && rawProfileId !== '' && Number.isInteger(Number(rawProfileId)) && Number(rawProfileId) > 0
      ? Number(rawProfileId)
      : null;

  const profileDetail = profileId ? getCatalogProfileDetail(profileId) : null;
  if (profileId && !profileDetail) {
    throw fail(`Catalog profile #${profileId} not found.`, 404);
  }

  const rawModelId =
    device.modelId ??
    device.catalog_model_id ??
    existingDevice?.modelId ??
    (profileId ? lookupCatalogModelIdForProfile(profileId) : null);
  const modelId =
    rawModelId !== null && rawModelId !== '' && Number.isInteger(Number(rawModelId)) && Number(rawModelId) > 0
      ? Number(rawModelId)
      : null;

  const deviceName = String(
    device.name ?? device.device_name ?? existingDevice?.name ?? '',
  ).trim();
  if (!deviceName) {
    throw fail('Device name is required.', 400);
  }

  const resolvedProtocol = String(
    device.protocol !== undefined
      ? (device.protocol ?? '')
      : (existingDevice?.protocol || profileDetail?.profile?.adapter_id || ''),
  ).trim();

  const resolvedDeviceType =
    device.deviceType ??
    device.device_type ??
    existingDevice?.deviceType ??
    profileDetail?.profile?.type_name ??
    '';
  const resolvedBrand =
    device.brand ??
    profileDetail?.profile?.brand_name ??
    existingDevice?.brand ??
    '';
  const resolvedModel =
    device.model ??
    profileDetail?.profile?.model_name ??
    existingDevice?.model ??
    '';

  const savedDevice = {
    ...(existingDevice || {}),
    ...device,
    id: deviceId,
    name: deviceName,
    deviceType: resolvedDeviceType,
    catalogTypeId: device.catalogTypeId ?? existingDevice?.catalogTypeId ?? null,
    brand: resolvedBrand,
    model: resolvedModel,
    modelId,
    profileId,
    protocol: resolvedProtocol,
    configured: Boolean(resolvedProtocol),
  };

  const catalogMeta = {
    deviceType: resolvedDeviceType || null,
    brand: resolvedBrand || null,
    model: resolvedModel || null,
    catalogModelId: modelId,
    catalogProfileId: profileId,
  };

  const existingMappings = Array.isArray(comm.mappings) ? comm.mappings : [];
  const otherDeviceMappings = existingMappings.filter(m => m.deviceId !== deviceId);
  const currentDeviceMappings = existingMappings.filter(m => m.deviceId === deviceId);
  const otherDevicesTags = otherDeviceMappings.length;

  let nextDeviceMappings;
  if (Array.isArray(selectedPoints)) {
    if (selectedPoints.length > 0 && !profileDetail) {
      throw fail('A valid catalog profileId is required when saving selectedPoints.', 400);
    }

    const pointById = new Map((profileDetail?.points || []).map(p => [Number(p.id), p]));
    const baseDeviceMappings = replaceDeviceMappings ? [] : [...currentDeviceMappings];
    const usedTags = new Set([...otherDeviceMappings, ...baseDeviceMappings].map(m => m.tag));
    const addedMappings = [];

    for (let idx = 0; idx < selectedPoints.length; idx += 1) {
      const item = selectedPoints[idx];
      const ptId = Number(
        isPlainObject(item) ? (item.pointId ?? item.id) : item,
      );
      const point = pointById.get(ptId);
      if (!point) {
        throw fail(`Catalog point #${ptId} was not found in profile #${profileId}.`, 400);
      }

      const rawCustomTag = isPlainObject(item) ? item.tagName : undefined;
      if (rawCustomTag !== undefined && rawCustomTag !== null && String(rawCustomTag).trim() !== '') {
        const cleanTag = validateCustomTagName(String(rawCustomTag));
        if (usedTags.has(cleanTag)) {
          throw fail(`Duplicate tag name "${cleanTag}" in project.`, 400);
        }
      }

      const mapping = buildCatalogMappingForDevice(
        savedDevice,
        point,
        rawCustomTag,
        usedTags,
        idx,
      );
      addedMappings.push(mapping);
    }

    nextDeviceMappings = [...baseDeviceMappings, ...addedMappings];
  } else {
    nextDeviceMappings = currentDeviceMappings;
  }

  const nextTotalTags = otherDevicesTags + nextDeviceMappings.length;
  if (summary.tagLimit !== null && nextTotalTags > summary.tagLimit) {
    const remaining = Math.max(0, summary.tagLimit - otherDevicesTags);
    throw fail(
      `Tag limit exceeded: project limit is ${summary.tagLimit} (${otherDevicesTags} used by other devices, ${remaining} remaining, attempted ${nextDeviceMappings.length}).`,
      400,
      {
        code: 'TAG_LIMIT_EXCEEDED',
        tagLimit: summary.tagLimit,
        otherDevicesTags,
        attempted: nextDeviceMappings.length,
        remaining,
      },
    );
  }

  const nextDevices = existingDevice
    ? comm.devices.map(d => (d.id === deviceId ? savedDevice : d))
    : [...comm.devices, savedDevice];
  const nextAllMappings = [...otherDeviceMappings, ...nextDeviceMappings];

  const { savedComm, deviceConfig } = runProjectsTransaction(() => {
    const commSaved = saveProjectCommunication(projectId, {
      version: 1,
      devices: nextDevices,
      mappings: nextAllMappings,
    });
    const cfgSaved = upsertDeviceConfigFromComm(projectId, savedDevice, catalogMeta);
    syncMainDeviceUpdateToLinkedSubScadas(projectId, savedDevice);
    return { savedComm: commSaved, deviceConfig: cfgSaved };
  });

  const updatedSummary = getProjectTagSummary(projectId);
  return {
    ok: true,
    device: savedDevice,
    config: {
      version: 1,
      devices: savedComm.devices,
      mappings: savedComm.mappings,
    },
    revision: savedComm.revision,
    updatedAt: savedComm.updated_at,
    tagSummary: {
      ...updatedSummary,
      otherDevicesTags,
      currentDeviceTags: nextDeviceMappings.length,
    },
    deviceConfig,
  };
}

/**
 * Remove a device and all of its tag mappings from BOTH `ngx_project_communication`
 * and `ngx_project_device_configs` atomically.
 *
 * @param {string} projectId
 * @param {string} deviceId
 */
export function deleteProjectDevice(projectId, deviceId) {
  if (!hasText(deviceId)) {
    throw fail('Device ID is required.', 400);
  }
  const cleanId = deviceId.trim();

  const { savedComm, deletedConfig } = runProjectsTransaction(() => {
    const comm = getProjectCommunication(projectId);
    const nextDevices = comm.devices.filter(d => d.id !== cleanId);
    const nextMappings = comm.mappings.filter(m => m.deviceId !== cleanId);
    const commSaved = saveProjectCommunication(projectId, {
      version: 1,
      devices: nextDevices,
      mappings: nextMappings,
    });
    const delCfg = deleteDeviceConfigById(projectId, cleanId);
    deleteDeviceLinksByMainDevice(projectId, cleanId);
    deleteDeviceLinkBySubDevice(projectId, cleanId);
    return { savedComm: commSaved, deletedConfig: delCfg };
  });

  return {
    ok: true,
    id: cleanId,
    deleted: deletedConfig.deleted,
    config: {
      version: 1,
      devices: savedComm.devices,
      mappings: savedComm.mappings,
    },
    tagSummary: getProjectTagSummary(projectId),
  };
}

function deviceConfigRowToCommDevice(cfgRow, existingCommDevice = null) {
  const base = existingCommDevice ? { ...existingCommDevice } : {};
  const conn = isPlainObject(cfgRow.connection) ? cfgRow.connection : {};
  const protocol = cfgRow.protocol || '';

  const commDevice = {
    ...base,
    id: cfgRow.id,
    name: cfgRow.device_name,
    deviceType: cfgRow.device_type ?? base.deviceType ?? '',
    catalogTypeId: base.catalogTypeId ?? null,
    brand: cfgRow.brand ?? '',
    model: cfgRow.model ?? '',
    modelId: cfgRow.catalog_model_id ?? null,
    profileId: cfgRow.catalog_profile_id ?? null,
    protocol,
    protocolLabel: protocol ? getProtocolLabel(protocol) : '',
    enabled: cfgRow.enabled !== false,
    configured: Boolean(protocol),
  };

  if (cfgRow.protocol_version) commDevice.protocolVersion = cfgRow.protocol_version;
  else delete commDevice.protocolVersion;

  if (cfgRow.device_host !== null && cfgRow.device_host !== undefined) commDevice.host = cfgRow.device_host;
  else delete commDevice.host;

  if (cfgRow.port !== null && cfgRow.port !== undefined) commDevice.port = cfgRow.port;
  else delete commDevice.port;

  if (cfgRow.com_port !== null && cfgRow.com_port !== undefined) commDevice.serialPath = cfgRow.com_port;
  else delete commDevice.serialPath;

  if (cfgRow.baud_rate !== null && cfgRow.baud_rate !== undefined) commDevice.baudRate = cfgRow.baud_rate;
  else delete commDevice.baudRate;

  if (cfgRow.parity !== null && cfgRow.parity !== undefined) commDevice.parity = cfgRow.parity;
  else delete commDevice.parity;

  if (cfgRow.data_bits !== null && cfgRow.data_bits !== undefined) commDevice.dataBits = cfgRow.data_bits;
  else delete commDevice.dataBits;

  if (cfgRow.stop_bits !== null && cfgRow.stop_bits !== undefined) commDevice.stopBits = cfgRow.stop_bits;
  else delete commDevice.stopBits;

  if (cfgRow.slave_id !== null && cfgRow.slave_id !== undefined) commDevice.unitId = cfgRow.slave_id;
  else delete commDevice.unitId;

  if (cfgRow.response_timeout_ms !== null && cfgRow.response_timeout_ms !== undefined) {
    commDevice.timeoutMs = cfgRow.response_timeout_ms;
  }
  if (cfgRow.inter_request_gap_ms !== null && cfgRow.inter_request_gap_ms !== undefined) {
    commDevice.interRequestGapMs = cfgRow.inter_request_gap_ms;
  }
  if (cfgRow.read_retries !== null && cfgRow.read_retries !== undefined) {
    commDevice.readRetries = cfgRow.read_retries;
  }
  if (cfgRow.backoff_ms !== null && cfgRow.backoff_ms !== undefined) {
    commDevice.backoffMs = cfgRow.backoff_ms;
  }

  // Carry over protocol-specific connection extras (e.g. pollMs, staleMs, rack, slot, driverConfig)
  for (const key of [
    'pollMs', 'staleMs', 'rack', 'slot', 'topic', 'qos', 'tls',
    'username', 'passwordEnv', 'rawListenAddress', 'connectionId',
    'catalogProtocolId', 'driverConfig',
  ]) {
    if (conn[key] !== undefined) {
      commDevice[key] = conn[key];
    }
  }

  return commDevice;
}

/**
 * Apply Device Config batch changes (devices & custom columns) and two-way sync
 * creates, updates, and deletes atomically into `ngx_project_communication`.
 *
 * @param {string} projectId
 * @param {object} body
 */
export function applyDeviceConfigAndSync(projectId, body) {
  return runProjectsTransaction(() => {
    const beforeCfg = listDeviceConfigs(projectId);
    const comm = getProjectCommunication(projectId);
    const beforeIds = new Set(
      [
        ...beforeCfg.devices.map(d => d.id),
        ...comm.devices.map(d => d.id),
      ].filter(hasText),
    );

    const result = applyDeviceConfigChanges(projectId, body);
    const existingById = new Map(comm.devices.map(d => [d.id, d]));

    const nextDevices = result.devices.map(cfgRow =>
      deviceConfigRowToCommDevice(cfgRow, existingById.get(cfgRow.id) || null),
    );
    const afterIds = new Set(nextDevices.map(d => d.id));
    const nextMappings = comm.mappings.filter(m => afterIds.has(m.deviceId));

    const savedComm = saveProjectCommunication(projectId, {
      version: 1,
      devices: nextDevices,
      mappings: nextMappings,
    });

    // Clean up Main <-> Sub-SCADA device links for any devices removed by this diff
    for (const removedId of beforeIds) {
      if (!afterIds.has(removedId)) {
        deleteDeviceLinksByMainDevice(projectId, removedId);
        deleteDeviceLinkBySubDevice(projectId, removedId);
      }
    }

    // Propagate surviving Main project device updates to linked Sub-SCADAs (zero loop overhead on single projects)
    const linkedMainDeviceIds = new Set(
      listDeviceLinksByMain(projectId).map(l => l.mainDeviceId),
    );
    if (linkedMainDeviceIds.size > 0) {
      for (const commDev of nextDevices) {
        if (hasText(commDev.id) && linkedMainDeviceIds.has(commDev.id)) {
          syncMainDeviceUpdateToLinkedSubScadas(projectId, commDev);
        }
      }
    }

    // Re-hydrate device configs so `tag_count` reflects any deleted device mappings
    const refreshed = listDeviceConfigs(projectId);
    return {
      ok: true,
      project_id: projectId,
      devices: refreshed.devices,
      custom_columns: refreshed.custom_columns,
      incomplete: refreshed.devices.filter(d => d.configuration_status === 'incomplete').length,
      communication: {
        version: 1,
        devices: savedComm.devices,
        mappings: savedComm.mappings,
      },
      tagSummary: getProjectTagSummary(projectId),
    };
  });
}

/**
 * Persist communication settings for an `ai-proj:<id>` scope coming from `/api/communication/*`:
 *  - Enforces project-wide `tagLimit`
 *  - Preserves draft device metadata (`deviceType`, `brand`, `model`, `catalogTypeId`)
 *  - Syncs saved devices back to `ngx_project_device_configs`
 *
 * @param {string} projectId
 * @param {{ version?: number, devices?: Array, mappings?: Array }} config
 */
export function syncScopedCommSettings(projectId, config) {
  if (!isPlainObject(config)) {
    throw fail('Communication config object is required.', 400);
  }
  const incomingDevices = Array.isArray(config.devices) ? config.devices : [];
  const incomingMappings = Array.isArray(config.mappings) ? config.mappings : [];

  const summary = getProjectTagSummary(projectId);
  if (summary.tagLimit !== null && incomingMappings.length > summary.tagLimit) {
    throw fail(
      `Tag limit exceeded: project limit is ${summary.tagLimit}, attempted ${incomingMappings.length}.`,
      400,
      {
        code: 'TAG_LIMIT_EXCEEDED',
        tagLimit: summary.tagLimit,
        otherDevicesTags: 0,
        attempted: incomingMappings.length,
        remaining: summary.tagLimit,
      },
    );
  }

  const saved = runProjectsTransaction(() => {
    const previous = getProjectCommunication(projectId);
    const prevById = new Map(previous.devices.map(d => [d.id, d]));
    const prevIds = new Set(previous.devices.map(d => d.id).filter(hasText));

    const enrichedDevices = incomingDevices.map(dev => {
      const prev = prevById.get(dev.id) || {};
      const profileId = dev.profileId ?? prev.profileId ?? null;
      const profileDetail = profileId ? getCatalogProfileDetail(Number(profileId)) : null;
      const resolvedProtocol = hasText(dev.protocol) ? dev.protocol.trim() : '';

      return {
        ...prev,
        ...dev,
        deviceType: dev.deviceType ?? prev.deviceType ?? profileDetail?.profile?.type_name ?? '',
        catalogTypeId: dev.catalogTypeId ?? prev.catalogTypeId ?? null,
        brand: dev.brand ?? prev.brand ?? profileDetail?.profile?.brand_name ?? '',
        model: dev.model ?? prev.model ?? profileDetail?.profile?.model_name ?? '',
        modelId: dev.modelId !== undefined ? dev.modelId : (prev.modelId ?? null),
        profileId,
        protocolLabel: resolvedProtocol ? getProtocolLabel(resolvedProtocol) : '',
        configured: Boolean(resolvedProtocol),
      };
    });

    const nextIds = new Set(enrichedDevices.map(d => d.id).filter(hasText));

    const savedComm = saveProjectCommunication(projectId, {
      version: 1,
      devices: enrichedDevices,
      mappings: incomingMappings,
    });

    for (const dev of enrichedDevices) {
      upsertDeviceConfigFromComm(projectId, dev, {
        deviceType: dev.deviceType || null,
        brand: dev.brand || null,
        model: dev.model || null,
        catalogModelId: dev.modelId ?? null,
        catalogProfileId: dev.profileId ?? null,
      });
    }

    // Clean up Main <-> Sub-SCADA device links for any devices removed in comm settings
    for (const removedId of prevIds) {
      if (!nextIds.has(removedId)) {
        deleteDeviceLinksByMainDevice(projectId, removedId);
        deleteDeviceLinkBySubDevice(projectId, removedId);
      }
    }

    // Propagate surviving Main project device updates to linked Sub-SCADAs without overwriting Sub-SCADA tags
    const linkedMainDeviceIds = new Set(
      listDeviceLinksByMain(projectId).map(l => l.mainDeviceId),
    );
    if (linkedMainDeviceIds.size > 0) {
      for (const dev of enrichedDevices) {
        if (hasText(dev.id) && linkedMainDeviceIds.has(dev.id)) {
          syncMainDeviceUpdateToLinkedSubScadas(projectId, dev);
        }
      }
    }

    return savedComm;
  });

  return {
    ok: true,
    scope: scopeForProjectId(projectId),
    config: {
      version: 1,
      devices: saved.devices,
      mappings: saved.mappings,
    },
    revision: String(saved.revision),
    updatedAt: saved.updated_at,
    tagSummary: getProjectTagSummary(projectId),
  };
}
