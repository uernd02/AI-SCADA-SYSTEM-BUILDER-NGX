// Infrastructure host adapters for the Recipes module.
// Implements the explicit port contracts in ../ports/recipePorts.mjs.
// ZERO business logic; ZERO cross-module JS imports (uses injected host objects only).

import { PORT_CONTRACTS, assertPortContract } from '../ports/recipePorts.mjs';

function normalizeCommObject(raw) {
  if (!raw || typeof raw !== 'object') return { devices: [], mappings: [] };
  const inner = raw.config && typeof raw.config === 'object' ? raw.config : raw;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

/**
 * Build host-boundary adapters bridging the Recipes module to the SCADA runtime.
 */
export function createHostAdapters({
  tagBus = null,
  getProjectComm = null,
  getProjectMeta = null,
  entitlements = null,
  modules = null,
  isLeaderForProject = null,
  isDeviceOwnedForProject = null,
  getRedundancyPolicy = null,
  featureId = 'recipes',
} = {}) {
  const tagGateway = assertPortContract('tagGateway', {
    async getLiveSnapshot(projectId) {
      if (!tagBus || typeof tagBus.getLiveSnapshot !== 'function') {
        return { projectId, tsMs: Date.now(), devices: [], tags: [] };
      }
      try {
        const snap = await Promise.resolve(tagBus.getLiveSnapshot(projectId));
        return snap || { projectId, tsMs: Date.now(), devices: [], tags: [] };
      } catch {
        return { projectId, tsMs: Date.now(), devices: [], tags: [] };
      }
    },

    async getProjectComm(projectId) {
      if (typeof getProjectComm !== 'function') {
        return { devices: [], mappings: [] };
      }
      try {
        return normalizeCommObject(await Promise.resolve(getProjectComm(projectId)));
      } catch {
        return { devices: [], mappings: [] };
      }
    },

    async writeTag({ projectId, mappingId, value, actor, source }) {
      if (!tagBus || typeof tagBus.writeTag !== 'function') {
        throw new Error('Live tagBus.writeTag interface is unavailable.');
      }
      return tagBus.writeTag({
        projectId,
        mappingId,
        value,
        actor,
        source: source || featureId,
      });
    },
  }, PORT_CONTRACTS.tagGateway);

  const alarmCheck = assertPortContract('alarmCheck', {
    async getCriticalAlarmCount(projectId) {
      let alarmsMod = null;
      if (modules) {
        if (typeof modules.get === 'function') alarmsMod = modules.get('alarms') || null;
        else if (typeof modules === 'object' && modules.alarms) alarmsMod = modules.alarms;
      }
      if (!alarmsMod || typeof alarmsMod.getSummary !== 'function') {
        return {
          available: false,
          count: null,
          error: 'Alarms module is unavailable or does not expose getSummary().',
        };
      }
      try {
        const summary = await Promise.resolve(alarmsMod.getSummary(projectId));
        const rawCrit = summary?.bySeverity?.critical ?? summary?.criticalCount ?? 0;
        const crit = Number(rawCrit);
        if (!Number.isFinite(crit) || crit < 0) {
          return {
            available: false,
            count: null,
            error: 'Alarms module returned an invalid critical alarm count.',
          };
        }
        return { available: true, count: crit };
      } catch (err) {
        return {
          available: false,
          count: null,
          error: String(err?.message || err || 'Failed to query Alarms module.'),
        };
      }
    },
  }, PORT_CONTRACTS.alarmCheck);

  const entitlement = assertPortContract('entitlement', {
    isEnforced(projectId) {
      if (!entitlements) return false;
      if (typeof entitlements.hasEntitlements === 'function') {
        return Boolean(entitlements.hasEntitlements(projectId));
      }
      return (
        typeof entitlements.isTagEnabled === 'function' ||
        typeof entitlements.filterTagsForFeature === 'function'
      );
    },

    isTagEnabled(projectId, tagName) {
      if (!entitlements) return true;
      if (typeof entitlements.isTagEnabled === 'function') {
        return entitlements.isTagEnabled(projectId, featureId, tagName) === true;
      }
      if (typeof entitlements.filterTagsForFeature === 'function') {
        const filtered = entitlements.filterTagsForFeature(projectId, featureId, [tagName], (t) => t);
        return Array.isArray(filtered) && filtered.length > 0;
      }
      return true;
    },

    filterTags(projectId, items, getTagName) {
      if (!entitlements) return items;
      if (typeof entitlements.filterTagsForFeature === 'function') {
        return entitlements.filterTagsForFeature(projectId, featureId, items, getTagName);
      }
      if (typeof entitlements.isTagEnabled === 'function') {
        return items.filter((item) => entitlements.isTagEnabled(projectId, featureId, getTagName(item)) === true);
      }
      return items;
    },
  }, PORT_CONTRACTS.entitlement);

  const redundancy = assertPortContract('redundancy', {
    assertWriteAllowed(projectId, deviceId = null) {
      const policy = typeof getRedundancyPolicy === 'function' ? getRedundancyPolicy() : null;
      const policyEnabled = Boolean(policy?.isEnabled?.());

      if (deviceId && typeof isDeviceOwnedForProject === 'function') {
        const owned = Boolean(isDeviceOwnedForProject(projectId, deviceId));
        if (!owned) {
          const ownerInfo = policy?.getOwnerInfo?.(projectId, deviceId) || null;
          return {
            ok: false,
            code: 'REDUNDANCY_WRITE_FENCED',
            error: `Write rejected: this node is not the active owner for device "${deviceId}".`,
            ownerNodeId: ownerInfo?.ownerNodeId,
            ownerBaseUrl: ownerInfo?.ownerBaseUrl,
          };
        }
      } else if (typeof isLeaderForProject === 'function') {
        const isLeader = Boolean(isLeaderForProject(projectId));
        if (!isLeader) {
          const ownerInfo = policy?.getOwnerInfo?.(projectId) || null;
          return {
            ok: false,
            code: 'REDUNDANCY_WRITE_FENCED',
            error: 'Write rejected: this node is currently in standby mode and fenced from PLC writes.',
            ownerNodeId: ownerInfo?.ownerNodeId,
            ownerBaseUrl: ownerInfo?.ownerBaseUrl,
          };
        }
      }

      if (policyEnabled && typeof policy?.canWrite === 'function') {
        const canWrite = policy.canWrite(projectId, deviceId);
        if (canWrite === false) {
          const ownerInfo = policy?.getOwnerInfo?.(projectId, deviceId) || null;
          return {
            ok: false,
            code: 'REDUNDANCY_WRITE_FENCED',
            error: 'Write rejected by active High Availability fencing policy.',
            ownerNodeId: ownerInfo?.ownerNodeId,
            ownerBaseUrl: ownerInfo?.ownerBaseUrl,
          };
        }
      }

      return { ok: true };
    },
  }, PORT_CONTRACTS.redundancy);

  const audit = assertPortContract('audit', {
    emit(projectId, event) {
      if (tagBus && typeof tagBus.emitEvent === 'function') {
        try {
          tagBus.emitEvent(projectId, {
            source: featureId,
            ...event,
          });
        } catch {
          // Never disrupt completed operations if audit bus errors.
        }
      }
    },
  }, PORT_CONTRACTS.audit);

  const projectMeta = {
    async getProjectName(projectId) {
      if (typeof getProjectMeta !== 'function') return projectId;
      try {
        const meta = await Promise.resolve(getProjectMeta(projectId));
        if (meta?.name || meta?.title) return String(meta.name || meta.title);
      } catch {
        // Fallback to projectId
      }
      return projectId;
    },
  };

  return {
    tagGateway,
    alarmCheck,
    entitlement,
    redundancy,
    audit,
    projectMeta,
  };
}
