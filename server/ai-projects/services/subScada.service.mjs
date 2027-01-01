// Sub-SCADA Application Service Layer
// Orchestrates Main <-> Sub-SCADA hierarchy, CRUD, atomic multi-target device assignment,
// metadata synchronization, and export bundling.
// Zero HTTP, zero DOM.

import { randomUUID } from 'node:crypto';
import { runProjectsTransaction } from '../db/projectsDb.mjs';
import {
  getProject,
  getProjectCommunication,
  saveProjectCommunication,
  getProjectTagSummary,
} from '../db/projectRepository.mjs';
import {
  listDeviceConfigs,
  upsertDeviceConfigFromComm,
  deleteDeviceConfigById,
} from '../db/deviceConfigRepository.mjs';
import {
  getRootProjectId,
  listSubScadasByParent,
  createSubScadaRow,
  renameSubScadaRow,
  deleteSubScadaRow,
  listDeviceLinksByMain,
  listDeviceLinksBySub,
  upsertDeviceLink,
  deleteDeviceLinkBySubDevice,
} from '../db/subScadaRepository.mjs';
import { getProtocolLabel } from '../domain/promptRangeParser.mjs';

const SYNCED_CONNECTION_KEYS = [
  'protocolVersion',
  'host',
  'port',
  'serialPath',
  'baudRate',
  'parity',
  'dataBits',
  'stopBits',
  'unitId',
  'timeoutMs',
  'interRequestGapMs',
  'readRetries',
  'backoffMs',
  'pollMs',
  'staleMs',
  'rack',
  'slot',
  'topic',
  'qos',
  'tls',
  'username',
  'passwordEnv',
  'rawListenAddress',
  'connectionId',
  'catalogProtocolId',
  'driverConfig',
  'enabled',
];

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateSubScadaName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 160) {
    throw fail('Sub-SCADA name must be 1 to 160 characters.', 400);
  }
  return name.trim();
}

function requireRootMainProject(mainProjectId) {
  const project = getProject(mainProjectId);
  if (project.parentProjectId) {
    throw fail('Operation must target a Main SCADA project, not a child Sub-SCADA.', 400);
  }
  return project;
}

function hydrateDeviceFromConfigRow(cfgRow) {
  const conn = isPlainObject(cfgRow.connection) ? cfgRow.connection : {};
  const protocol = cfgRow.protocol || '';
  const dev = {
    id: cfgRow.id,
    name: cfgRow.device_name,
    deviceType: cfgRow.device_type || '',
    catalogTypeId: null,
    brand: cfgRow.brand || '',
    model: cfgRow.model || '',
    modelId: cfgRow.catalog_model_id ?? null,
    profileId: cfgRow.catalog_profile_id ?? null,
    protocol,
    protocolLabel: protocol ? getProtocolLabel(protocol) : '',
    enabled: cfgRow.enabled !== false,
    configured: cfgRow.configuration_status === 'complete',
    configuration_status: cfgRow.configuration_status || 'incomplete',
  };

  if (cfgRow.protocol_version) dev.protocolVersion = cfgRow.protocol_version;
  if (cfgRow.device_host !== null && cfgRow.device_host !== undefined) dev.host = cfgRow.device_host;
  if (cfgRow.port !== null && cfgRow.port !== undefined) dev.port = cfgRow.port;
  if (cfgRow.com_port !== null && cfgRow.com_port !== undefined) dev.serialPath = cfgRow.com_port;
  if (cfgRow.baud_rate !== null && cfgRow.baud_rate !== undefined) dev.baudRate = cfgRow.baud_rate;
  if (cfgRow.parity !== null && cfgRow.parity !== undefined) dev.parity = cfgRow.parity;
  if (cfgRow.data_bits !== null && cfgRow.data_bits !== undefined) dev.dataBits = cfgRow.data_bits;
  if (cfgRow.stop_bits !== null && cfgRow.stop_bits !== undefined) dev.stopBits = cfgRow.stop_bits;
  if (cfgRow.slave_id !== null && cfgRow.slave_id !== undefined) dev.unitId = cfgRow.slave_id;
  if (cfgRow.response_timeout_ms !== null && cfgRow.response_timeout_ms !== undefined) dev.timeoutMs = cfgRow.response_timeout_ms;
  if (cfgRow.inter_request_gap_ms !== null && cfgRow.inter_request_gap_ms !== undefined) dev.interRequestGapMs = cfgRow.inter_request_gap_ms;
  if (cfgRow.read_retries !== null && cfgRow.read_retries !== undefined) dev.readRetries = cfgRow.read_retries;
  if (cfgRow.backoff_ms !== null && cfgRow.backoff_ms !== undefined) dev.backoffMs = cfgRow.backoff_ms;

  for (const key of ['pollMs', 'staleMs', 'rack', 'slot', 'topic', 'qos', 'tls', 'username', 'passwordEnv', 'rawListenAddress', 'connectionId', 'catalogProtocolId', 'driverConfig']) {
    if (conn[key] !== undefined) dev[key] = conn[key];
  }

  return dev;
}

function mergeProjectDevicesAndMappings(projectId) {
  const comm = getProjectCommunication(projectId);
  const cfg = listDeviceConfigs(projectId);
  const mappings = Array.isArray(comm.mappings) ? comm.mappings : [];

  const tagCountsByDeviceId = new Map();
  for (const m of mappings) {
    if (hasText(m?.deviceId)) {
      tagCountsByDeviceId.set(m.deviceId, (tagCountsByDeviceId.get(m.deviceId) || 0) + 1);
    }
  }

  const cfgById = new Map(cfg.devices.map(c => [c.id, c]));
  const merged = [];
  const seenIds = new Set();

  for (const dev of comm.devices) {
    if (!dev || !hasText(dev.id)) continue;
    seenIds.add(dev.id);
    const cfgRow = cfgById.get(dev.id) || null;
    const protocol = dev.protocol || cfgRow?.protocol || '';
    merged.push({
      ...(cfgRow ? hydrateDeviceFromConfigRow(cfgRow) : {}),
      ...dev,
      protocol,
      protocolLabel: protocol ? (dev.protocolLabel || getProtocolLabel(protocol)) : '',
      configuration_status: cfgRow?.configuration_status || (dev.configured ? 'complete' : 'incomplete'),
      tagCount: tagCountsByDeviceId.get(dev.id) || 0,
    });
  }

  for (const cfgRow of cfg.devices) {
    if (seenIds.has(cfgRow.id)) continue;
    seenIds.add(cfgRow.id);
    const hydrated = hydrateDeviceFromConfigRow(cfgRow);
    hydrated.tagCount = tagCountsByDeviceId.get(cfgRow.id) || 0;
    merged.push(hydrated);
  }

  return {
    devices: merged,
    mappings,
    deviceConfigs: cfg.devices,
  };
}

function buildSyncedDeviceMetadata(mainDev, existingSubDev = null, subDeviceId = null) {
  const base = existingSubDev ? { ...existingSubDev } : {};
  const protocol = mainDev.protocol ?? '';
  const merged = {
    ...base,
    id: subDeviceId || existingSubDev?.id || randomUUID(),
    sourceMainDeviceId: mainDev.id,
    name: mainDev.name || existingSubDev?.name || 'Device',
    deviceType: mainDev.deviceType ?? existingSubDev?.deviceType ?? '',
    catalogTypeId: mainDev.catalogTypeId ?? existingSubDev?.catalogTypeId ?? null,
    brand: mainDev.brand ?? '',
    model: mainDev.model ?? '',
    modelId: mainDev.modelId ?? null,
    profileId: mainDev.profileId ?? null,
    protocol,
    protocolLabel: protocol ? (mainDev.protocolLabel || getProtocolLabel(protocol)) : '',
    configured: Boolean(mainDev.configured),
  };

  for (const key of SYNCED_CONNECTION_KEYS) {
    if (mainDev[key] !== undefined) {
      merged[key] = mainDev[key];
    } else if (!existingSubDev || Object.hasOwn(merged, key)) {
      delete merged[key];
    }
  }

  return merged;
}

function buildCatalogMeta(dev) {
  return {
    deviceType: dev.deviceType || null,
    brand: dev.brand || null,
    model: dev.model || null,
    catalogModelId: dev.modelId ?? null,
    catalogProfileId: dev.profileId ?? null,
  };
}

function resolveUniqueDeviceName(desiredName, existingDevices, excludeId = null) {
  const usedLower = new Set(
    existingDevices
      .filter(d => d && d.id !== excludeId && hasText(d.name))
      .map(d => d.name.trim().toLowerCase()),
  );
  const cleanDesired = String(desiredName || 'Device').trim();
  if (!usedLower.has(cleanDesired.toLowerCase())) {
    return cleanDesired;
  }
  let suffix = 2;
  while (suffix < 10000) {
    const candidate = `${cleanDesired.slice(0, 150)} (${suffix})`;
    if (!usedLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    suffix += 1;
  }
  return `${cleanDesired.slice(0, 140)}-${randomUUID().slice(0, 6)}`;
}

function resolveUniqueTagName(desiredTag, usedTags) {
  const clean = String(desiredTag || 'Tag').trim();
  if (!usedTags.has(clean)) return clean;
  let suffix = 2;
  while (suffix < 10000) {
    const candidate = `${clean.slice(0, 148)}_${suffix}`;
    if (!usedTags.has(candidate)) return candidate;
    suffix += 1;
  }
  return `${clean.slice(0, 140)}_${randomUUID().slice(0, 6)}`;
}

/**
 * Load the full Main SCADA + Sub-SCADA hierarchy.
 * Accepts either a Main project ID or a child Sub-SCADA project ID (always resolves to root Main project).
 *
 * @param {string} projectId
 */
export function getProjectHierarchy(projectId) {
  const mainProjectId = getRootProjectId(projectId);
  const mainProj = getProject(mainProjectId);
  const mainData = mergeProjectDevicesAndMappings(mainProjectId);

  const subRows = listSubScadasByParent(mainProjectId);
  const allLinks = listDeviceLinksByMain(mainProjectId);

  const subNameById = new Map(subRows.map(s => [s.id, s.name]));
  const linksBySubId = new Map();
  const assignmentsByMainDeviceId = {};

  for (const link of allLinks) {
    const subList = linksBySubId.get(link.subScadaId) || [];
    subList.push(link);
    linksBySubId.set(link.subScadaId, subList);

    if (!assignmentsByMainDeviceId[link.mainDeviceId]) {
      assignmentsByMainDeviceId[link.mainDeviceId] = [];
    }
    assignmentsByMainDeviceId[link.mainDeviceId].push({
      subScadaId: link.subScadaId,
      subScadaName: subNameById.get(link.subScadaId) || '',
      subDeviceId: link.subDeviceId,
    });
  }

  const subScadas = subRows.map(sub => {
    const subData = mergeProjectDevicesAndMappings(sub.id);
    const subLinks = linksBySubId.get(sub.id) || [];
    return {
      id: sub.id,
      name: sub.name,
      type: sub.type,
      designMode: sub.designMode,
      tagLimit: sub.tagLimit,
      parentProjectId: mainProjectId,
      subScadaOrder: sub.subScadaOrder,
      deviceCount: subData.devices.length,
      tagCount: subData.mappings.length,
      devices: subData.devices,
      mappings: subData.mappings,
      linkedMainDeviceIds: subLinks.map(l => l.mainDeviceId),
    };
  });

  return {
    ok: true,
    mainProject: {
      id: mainProj.id,
      name: mainProj.name,
      type: mainProj.type,
      designMode: mainProj.designMode,
      tagLimit: mainProj.tagLimit,
      deviceCount: mainData.devices.length,
      tagCount: mainData.mappings.length,
      devices: mainData.devices,
      mappings: mainData.mappings,
    },
    subScadas,
    assignmentsByMainDeviceId,
  };
}

/**
 * Create a new Sub-SCADA child project under a Main SCADA project.
 * Prevents duplicate Sub-SCADA names (case-insensitive) under the same Main project (HTTP 409).
 *
 * @param {string} mainProjectId
 * @param {{ name: string }} input
 */
export function createSubScadaUnderMain(mainProjectId, { name } = {}) {
  const mainProj = requireRootMainProject(mainProjectId);
  const subName = validateSubScadaName(name);

  const existing = listSubScadasByParent(mainProj.id);
  if (existing.some(s => s.name.toLowerCase() === subName.toLowerCase())) {
    throw fail(`Sub-SCADA "${subName}" already exists under "${mainProj.name}".`, 409);
  }

  const created = createSubScadaRow(mainProj.id, {
    name: subName,
    type: mainProj.type,
    designMode: mainProj.designMode,
    tagLimit: mainProj.tagLimit,
  });

  const hierarchy = getProjectHierarchy(mainProj.id);
  const subScada = hierarchy.subScadas.find(s => s.id === created.id) || created;

  return {
    ok: true,
    subScada,
    hierarchy,
  };
}

/**
 * Rename a Sub-SCADA child project under a Main SCADA project.
 *
 * @param {string} mainProjectId
 * @param {string} subScadaId
 * @param {{ name: string }} input
 */
export function renameSubScadaUnderMain(mainProjectId, subScadaId, { name } = {}) {
  const mainProj = requireRootMainProject(mainProjectId);
  const nextName = validateSubScadaName(name);

  const existing = listSubScadasByParent(mainProj.id);
  const target = existing.find(s => s.id === subScadaId);
  if (!target) {
    throw fail('Sub-SCADA project not found under this Main SCADA.', 404);
  }
  if (existing.some(s => s.id !== subScadaId && s.name.toLowerCase() === nextName.toLowerCase())) {
    throw fail(`Sub-SCADA "${nextName}" already exists under "${mainProj.name}".`, 409);
  }

  renameSubScadaRow(mainProj.id, subScadaId, nextName);
  const hierarchy = getProjectHierarchy(mainProj.id);
  const subScada = hierarchy.subScadas.find(s => s.id === subScadaId);

  return {
    ok: true,
    subScada,
    hierarchy,
  };
}

/**
 * Delete a Sub-SCADA child project under a Main SCADA project.
 *
 * @param {string} mainProjectId
 * @param {string} subScadaId
 */
export function deleteSubScadaUnderMain(mainProjectId, subScadaId) {
  const mainProj = requireRootMainProject(mainProjectId);
  const { deletedId } = deleteSubScadaRow(mainProj.id, subScadaId);
  const hierarchy = getProjectHierarchy(mainProj.id);

  return {
    ok: true,
    deletedId,
    hierarchy,
  };
}

/**
 * Atomically assign selected Main SCADA devices to 1 Sub-SCADA, a chosen subset,
 * or all Sub-SCADAs (`assignToAll: true`).
 *
 * @param {string} mainProjectId
 * @param {{
 *   deviceIds: string[],
 *   targetSubScadaIds?: string[],
 *   assignToAll?: boolean,
 * }} input
 */
export function assignMainDevicesToSubScadas(
  mainProjectId,
  { deviceIds, targetSubScadaIds, assignToAll = false } = {},
) {
  const mainProj = requireRootMainProject(mainProjectId);

  if (!Array.isArray(deviceIds) || deviceIds.length === 0) {
    throw fail('At least one Main SCADA deviceId is required.', 400);
  }
  const uniqueDeviceIds = [...new Set(deviceIds.map(id => String(id || '').trim()).filter(Boolean))];
  if (uniqueDeviceIds.length === 0) {
    throw fail('At least one valid Main SCADA deviceId is required.', 400);
  }

  const mainData = mergeProjectDevicesAndMappings(mainProj.id);
  const mainDeviceById = new Map(mainData.devices.map(d => [d.id, d]));

  const selectedMainDevices = [];
  for (const devId of uniqueDeviceIds) {
    const dev = mainDeviceById.get(devId);
    if (!dev) {
      throw fail(`Main SCADA device "${devId}" was not found.`, 404);
    }
    selectedMainDevices.push(dev);
  }

  const childSubScadas = listSubScadasByParent(mainProj.id);
  const childIdSet = new Set(childSubScadas.map(s => s.id));

  let resolvedTargetIds = [];
  if (assignToAll === true) {
    if (childSubScadas.length === 0) {
      throw fail('No Sub-SCADA projects exist under this Main SCADA.', 400);
    }
    resolvedTargetIds = childSubScadas.map(s => s.id);
  } else {
    if (!Array.isArray(targetSubScadaIds) || targetSubScadaIds.length === 0) {
      throw fail('Select at least one target Sub-SCADA or set assignToAll to true.', 400);
    }
    const dedupedTargets = [...new Set(targetSubScadaIds.map(id => String(id || '').trim()).filter(Boolean))];
    if (dedupedTargets.length === 0) {
      throw fail('Select at least one valid target Sub-SCADA.', 400);
    }
    for (const tid of dedupedTargets) {
      if (!childIdSet.has(tid)) {
        throw fail(`Sub-SCADA "${tid}" does not belong to Main SCADA "${mainProj.name}".`, 404);
      }
    }
    resolvedTargetIds = dedupedTargets;
  }

  const mainMappingsByDeviceId = new Map();
  for (const m of mainData.mappings) {
    if (!hasText(m?.deviceId)) continue;
    const list = mainMappingsByDeviceId.get(m.deviceId) || [];
    list.push(m);
    mainMappingsByDeviceId.set(m.deviceId, list);
  }

  let assignedCount = 0;

  runProjectsTransaction(() => {
    for (const subId of resolvedTargetIds) {
      const subComm = getProjectCommunication(subId);
      const subSummary = getProjectTagSummary(subId);
      const subLinks = listDeviceLinksBySub(subId);
      const linkByMainDevId = new Map(subLinks.map(l => [l.mainDeviceId, l]));

      const nextSubDevices = [...subComm.devices];
      const nextSubMappings = [...subComm.mappings];
      const usedSubTags = new Set(nextSubMappings.map(m => m.tag));
      const touchedDevices = [];

      for (const mainDev of selectedMainDevices) {
        const existingLink = linkByMainDevId.get(mainDev.id);
        const existingSubIdx = existingLink
          ? nextSubDevices.findIndex(d => d.id === existingLink.subDeviceId)
          : -1;

        if (existingLink && existingSubIdx >= 0) {
          // Already linked: update device metadata cleanly while preserving Sub-SCADA's own tag mappings
          const existingSubDev = nextSubDevices[existingSubIdx];
          const updatedSubDev = buildSyncedDeviceMetadata(mainDev, existingSubDev, existingSubDev.id);
          updatedSubDev.name = resolveUniqueDeviceName(updatedSubDev.name, nextSubDevices, existingSubDev.id);
          nextSubDevices[existingSubIdx] = updatedSubDev;
          touchedDevices.push(updatedSubDev);
          assignedCount += 1;
        } else {
          // Not yet linked: create new Sub-SCADA device + copy any already-configured Main mappings (respecting tagLimit)
          const subDeviceId = randomUUID();
          const newSubDev = buildSyncedDeviceMetadata(mainDev, null, subDeviceId);
          newSubDev.name = resolveUniqueDeviceName(newSubDev.name, nextSubDevices, null);
          nextSubDevices.push(newSubDev);
          touchedDevices.push(newSubDev);

          const sourceMappings = mainMappingsByDeviceId.get(mainDev.id) || [];
          for (const srcMap of sourceMappings) {
            if (subSummary.tagLimit !== null && nextSubMappings.length >= subSummary.tagLimit) {
              break;
            }
            const uniqueTag = resolveUniqueTagName(srcMap.tag, usedSubTags);
            usedSubTags.add(uniqueTag);
            nextSubMappings.push({
              ...srcMap,
              id: randomUUID(),
              deviceId: subDeviceId,
              tag: uniqueTag,
              displayName: srcMap.displayName === srcMap.tag ? uniqueTag : (srcMap.displayName || uniqueTag),
            });
          }

          upsertDeviceLink({
            mainProjectId: mainProj.id,
            subScadaId: subId,
            mainDeviceId: mainDev.id,
            subDeviceId,
          });
          assignedCount += 1;
        }
      }

      saveProjectCommunication(subId, {
        version: 1,
        devices: nextSubDevices,
        mappings: nextSubMappings,
      });

      for (const dev of touchedDevices) {
        upsertDeviceConfigFromComm(subId, dev, buildCatalogMeta(dev));
      }
    }
  });

  const hierarchy = getProjectHierarchy(mainProj.id);
  return {
    ok: true,
    assignedCount,
    targetSubScadaIds: resolvedTargetIds,
    hierarchy,
  };
}

/**
 * Remove a device and its mappings from a Sub-SCADA (comm + device_configs + link table) atomically.
 *
 * @param {string} mainProjectId
 * @param {string} subScadaId
 * @param {string} subDeviceId
 */
export function removeDeviceFromSubScada(mainProjectId, subScadaId, subDeviceId) {
  const mainProj = requireRootMainProject(mainProjectId);
  if (!hasText(subScadaId)) throw fail('Sub-SCADA ID is required.', 400);
  if (!hasText(subDeviceId)) throw fail('Device ID is required.', 400);

  const cleanSubId = subScadaId.trim();
  const cleanDevId = subDeviceId.trim();

  const children = listSubScadasByParent(mainProj.id);
  if (!children.some(s => s.id === cleanSubId)) {
    throw fail('Sub-SCADA project not found under this Main SCADA.', 404);
  }

  runProjectsTransaction(() => {
    const subComm = getProjectCommunication(cleanSubId);
    const nextDevices = subComm.devices.filter(d => d.id !== cleanDevId);
    const nextMappings = subComm.mappings.filter(m => m.deviceId !== cleanDevId);

    saveProjectCommunication(cleanSubId, {
      version: 1,
      devices: nextDevices,
      mappings: nextMappings,
    });
    deleteDeviceConfigById(cleanSubId, cleanDevId);
    deleteDeviceLinkBySubDevice(cleanSubId, cleanDevId);
  });

  return {
    ok: true,
    removedDeviceId: cleanDevId,
    hierarchy: getProjectHierarchy(mainProj.id),
  };
}

/**
 * Sync Main SCADA device metadata updates (name, type, brand, model, protocol, catalog IDs,
 * connection params) to all linked Sub-SCADA devices without deleting the Sub-SCADA's own tags.
 * Fast no-op for single projects or unlinked devices.
 *
 * @param {string} mainProjectId
 * @param {object} updatedMainDevice
 */
export function syncMainDeviceUpdateToLinkedSubScadas(mainProjectId, updatedMainDevice) {
  if (!hasText(mainProjectId) || !isPlainObject(updatedMainDevice) || !hasText(updatedMainDevice.id)) {
    return { syncedCount: 0 };
  }

  const links = listDeviceLinksByMain(mainProjectId).filter(
    l => l.mainDeviceId === updatedMainDevice.id,
  );
  if (links.length === 0) {
    return { syncedCount: 0 };
  }

  let syncedCount = 0;

  runProjectsTransaction(() => {
    for (const link of links) {
      const subComm = getProjectCommunication(link.subScadaId);
      const subIdx = subComm.devices.findIndex(d => d.id === link.subDeviceId);
      if (subIdx < 0) continue;

      const existingSubDev = subComm.devices[subIdx];
      const mergedSubDev = buildSyncedDeviceMetadata(updatedMainDevice, existingSubDev, existingSubDev.id);
      // Avoid breaking unique device names if the Sub-SCADA has another device with the same name
      const nameCollision = subComm.devices.some(
        d => d.id !== existingSubDev.id && hasText(d.name) && d.name.trim().toLowerCase() === mergedSubDev.name.trim().toLowerCase(),
      );
      if (nameCollision) {
        mergedSubDev.name = existingSubDev.name;
      }

      const nextDevices = subComm.devices.map((d, idx) => (idx === subIdx ? mergedSubDev : d));
      saveProjectCommunication(link.subScadaId, {
        version: 1,
        devices: nextDevices,
        mappings: subComm.mappings,
      });
      upsertDeviceConfigFromComm(link.subScadaId, mergedSubDev, buildCatalogMeta(mergedSubDev));
      syncedCount += 1;
    }
  });

  return { syncedCount };
}

/**
 * Return export bundles for all child Sub-SCADAs of a Main SCADA project.
 * Returns `[]` for single projects or if `projectId` is itself a child Sub-SCADA.
 *
 * @param {string} projectId
 */
export function getProjectSubScadasExportBundle(projectId) {
  if (!hasText(projectId)) return [];

  let project;
  try {
    project = getProject(projectId);
  } catch {
    return [];
  }

  if (project.parentProjectId) {
    return [];
  }

  const subRows = listSubScadasByParent(project.id);
  if (subRows.length === 0) {
    return [];
  }

  return subRows.map(sub => {
    const comm = getProjectCommunication(sub.id);
    const cfg = listDeviceConfigs(sub.id);
    const links = listDeviceLinksBySub(sub.id);
    return {
      id: sub.id,
      name: sub.name,
      subScadaOrder: sub.subScadaOrder,
      communication: {
        version: 1,
        devices: comm.devices,
        mappings: comm.mappings,
      },
      deviceConfigs: cfg.devices,
      linkedMainDeviceIds: links.map(l => l.mainDeviceId),
    };
  });
}
