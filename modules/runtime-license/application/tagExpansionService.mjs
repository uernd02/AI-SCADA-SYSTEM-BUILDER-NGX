// Pure Application Service for Phase 5.2 (Append-Only Committed Tag Registry & Tamper Guard),
// Phase 5.3 (Multi-Device Draft Selection & Zero-Restart Hot-Reload), and
// Phase 5.4 (Standalone Continue to Feature Builder — Built-In Features Only).
// STRICT CLEAN LAYER: Depends ONLY on ../domain/*, ../ports/*, and injected callbacks. ZERO direct fs/http/sqlite!

import { randomUUID } from 'node:crypto';
import { assertNoPrototypePollution, makeDomainError } from '../domain/contracts.mjs';
import {
  auditCommConfigAgainstRegistry,
  computeTagBindingHash,
  normalizeTagNameStrict,
  STANDALONE_FEATURE_TAG_TARGETS,
  validateAppendOnlyCommMutation,
  validateMultiDeviceDraftSelection,
  validateStandaloneFeatureBuilderApply,
} from '../domain/tagQuotaDomain.mjs';
import { assertCommittedTagRegistryPort } from '../ports/contracts.mjs';

const VALID_CUSTOM_DATA_TYPES = new Set([
  'uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'boolean', 'string', 'number',
]);
const VALID_MODBUS_AREAS = new Set(['holding', 'input', 'coil', 'discrete']);
const VALID_BYTE_ORDERS = new Set(['ABCD', 'CDAB', 'BADC', 'DCBA']);
const VALID_S7_AREAS = new Set(['DB', 'I', 'Q', 'M']);
const VALID_ACCESS_MODES = new Set(['read', 'write', 'read-write']);

function modbusRegisterCount(type) {
  if (type === 'float64') return 4;
  return type === 'uint32' || type === 'int32' || type === 'float32' ? 2 : 1;
}

export function createTagExpansionService({
  projectId,
  licenseService,
  committedRegistry,
  getRawCommConfig,
  getBaseProjectMappings = () => [],
  getBaseProjectDevices = () => [],
  getProjectMetaTagLimit = () => null,
  saveCommittedCommConfig,
  validateCommConfigBeforeCommit = null,
  writeCommConfigInTx = null,
  afterCommConfigCommitted = null,
  getCatalogProfileDetail = null,
  mapCatalogPointToMapping = null,
  onHotReloadCommittedTags = null,
  getBuiltInFeatureModules = () => [],
  getCurrentFeatureConfig = () => null,
  applyStandaloneFeatureConfig = null,
  alarmSink = { emitLicenseEvent: () => {} },
}) {
  if (!projectId) throw new Error('createTagExpansionService requires projectId.');
  if (!licenseService) throw new Error('createTagExpansionService requires licenseService.');
  assertCommittedTagRegistryPort(committedRegistry);
  if (typeof getRawCommConfig !== 'function') throw new Error('createTagExpansionService requires getRawCommConfig.');
  if (typeof saveCommittedCommConfig !== 'function') throw new Error('createTagExpansionService requires saveCommittedCommConfig.');

  const pid = String(projectId).trim();
  let lastTamperAlarmSignature = '';
  let lastAuditSnapshot = {
    tamperDetected: false,
    reasons: [],
    excessTags: [],
    tamperedTags: [],
    missingCommittedTags: [],
    tamperedDevices: [],
    metaTagLimitTampered: false,
    authorizedTagSet: new Set(),
    checkedAt: null,
  };
  let commitInFlight = false;

  function emitEventSafe(evt) {
    try {
      alarmSink.emitLicenseEvent({
        projectId: pid,
        category: 'LICENSE',
        source: 'runtime-tag-quota-guard',
        tsMs: Date.now(),
        ...evt,
      });
    } catch {
      // Never interrupt SCADA runtime on alarm sink errors
    }
  }

  function getVerifiedTagQuota() {
    if (!licenseService.isEnforced()) return null;
    const cap = licenseService.getVerifiedTagLimit();
    return Number.isInteger(cap) && cap > 0 ? cap : 0;
  }

  /**
   * Build authoritative device protocol map from immutable BASE_PROJECT_BUNDLE devices first,
   * supplemented by current comm devices for non-base devices hosting committed tags.
   */
  function buildCommittedDeviceProtocolMap(commDevices, committedRows) {
    const devProto = new Map();
    const committedDevIds = new Set(committedRows.map((r) => r.deviceId).filter(Boolean));
    const baseDevs = typeof getBaseProjectDevices === 'function' ? getBaseProjectDevices() : [];
    for (const d of Array.isArray(baseDevs) ? baseDevs : []) {
      const id = typeof d?.id === 'string' ? d.id.trim() : '';
      const proto = typeof d?.protocol === 'string' ? d.protocol.trim().toLowerCase() : '';
      if (id && proto && committedDevIds.has(id)) {
        devProto.set(id, proto);
      }
    }
    for (const d of Array.isArray(commDevices) ? commDevices : []) {
      const id = typeof d?.id === 'string' ? d.id.trim() : '';
      const proto = typeof d?.protocol === 'string' ? d.protocol.trim().toLowerCase() : '';
      if (id && proto && committedDevIds.has(id) && !devProto.has(id)) {
        devProto.set(id, proto);
      }
    }
    return devProto;
  }

  /**
   * 5.2 Seed `ngx_committed_tags` ONCE on genuine first activation / cold boot from immutable
   * `BASE_PROJECT_BUNDLE.communication.mappings` (capped dynamically by `verifiedTagQuota`).
   * NEVER silently re-seeds if registry/anchors/HMAC key were ever initialized or if unlockSeq > 0!
   */
  function initializeCommittedRegistry({ actor = 'initial-export' } = {}) {
    if (!licenseService.isEnforced() || !licenseService.isActivated()) {
      return null;
    }
    const verifiedQuota = getVerifiedTagQuota();
    const highestUnlockSeq = Number(licenseService.getHighestUnlockSeq?.() || 0);

    if (!committedRegistry.hasEverBeenInitialized() && highestUnlockSeq === 0) {
      const baseMappings = getBaseProjectMappings();
      // STRICT: Seed ONLY from immutable BASE_PROJECT_BUNDLE mappings (never untrusted rawCommConfig!)
      const seedSource = Array.isArray(baseMappings) ? baseMappings : [];
      committedRegistry.seedInitialCommittedTags(seedSource, {
        verifiedTagQuota: verifiedQuota,
        actor,
      });
    }
    return auditAndFilterCommConfig(getRawCommConfig());
  }

  /**
   * 5.2 Audit `rawCommConfig` against DPAPI-HMAC verified `ngx_committed_tags` & cryptographic `verifiedTagQuota`.
   * NEVER silently re-seeds! If the committed tag registry was wiped or never seeded after activation,
   * fails CLOSED (`tamperDetected: true`, strips all mappings) and raises a critical tamper alarm!
   */
  function auditAndFilterCommConfig(rawCommConfig) {
    if (!licenseService.isEnforced() || !licenseService.isActivated()) {
      return {
        tamperDetected: false,
        reasons: [],
        excessTags: [],
        tamperedTags: [],
        missingCommittedTags: [],
        tamperedDevices: [],
        metaTagLimitTampered: false,
        authorizedTagSet: new Set((rawCommConfig?.mappings || []).map((m) => m?.tag).filter(Boolean)),
        filteredConfig: rawCommConfig,
        changed: false,
      };
    }

    const verifiedQuota = getVerifiedTagQuota();
    const regState = committedRegistry.verifyAndReadAll();

    // Fail-closed if registry was wiped/deleted after activation (CRIT-1: ZERO silent re-seeding!)
    if (!regState.seeded) {
      const reason = 'COMMITTED_TAG_REGISTRY_RESET_DETECTED: Committed tag registry and anchors were wiped or not initialized (fail-closed).';
      const rawDevices = Array.isArray(rawCommConfig?.devices) ? rawCommConfig.devices : [];
      const rawMappings = Array.isArray(rawCommConfig?.mappings) ? rawCommConfig.mappings : [];
      const excessTags = rawMappings.map((m) => String(m?.tag || '').trim()).filter(Boolean);
      const failAudit = {
        tamperDetected: true,
        reasons: [reason],
        excessTags,
        tamperedTags: [],
        missingCommittedTags: [],
        tamperedDevices: [],
        metaTagLimitTampered: false,
        authorizedTagSet: new Set(),
        filteredConfig: { version: 1, devices: rawDevices, mappings: [] },
        changed: rawMappings.length > 0,
      };
      lastAuditSnapshot = { ...failAudit, checkedAt: new Date().toISOString() };
      const alarmSig = `UNSEEDED_RESET|${excessTags.join(',')}`;
      if (alarmSig !== lastTamperAlarmSignature) {
        lastTamperAlarmSignature = alarmSig;
        emitEventSafe({
          severity: 'critical',
          action: 'LICENSE_TAG_QUOTA_TAMPER_DETECTED',
          detail: reason,
          metadata: { verifiedTagQuota: verifiedQuota, excessTags: excessTags.slice(0, 20) },
        });
      }
      return failAudit;
    }

    const authoritativeDeviceProtocols = buildCommittedDeviceProtocolMap(rawCommConfig?.devices, regState.committedRows);

    const audit = auditCommConfigAgainstRegistry({
      rawCommConfig,
      committedRows: regState.committedRows,
      authoritativeDeviceProtocols,
      registryTampered: regState.tampered,
      registryTamperReason: regState.tamperReason,
      verifiedTagQuota: verifiedQuota,
      projectMetaTagLimit: getProjectMetaTagLimit(),
    });

    lastAuditSnapshot = {
      tamperDetected: audit.tamperDetected,
      reasons: audit.reasons,
      excessTags: audit.excessTags,
      tamperedTags: audit.tamperedTags,
      missingCommittedTags: audit.missingCommittedTags,
      tamperedDevices: audit.tamperedDevices || [],
      metaTagLimitTampered: audit.metaTagLimitTampered,
      authorizedTagSet: audit.authorizedTagSet,
      checkedAt: new Date().toISOString(),
    };

    const alarmSig = audit.tamperDetected
      ? `${audit.excessTags.join(',')}|${audit.tamperedTags.join(',')}|${audit.missingCommittedTags.join(',')}|${(audit.tamperedDevices || []).join(',')}|${regState.tampered}|${audit.metaTagLimitTampered}`
      : '';
    if (alarmSig && alarmSig !== lastTamperAlarmSignature) {
      lastTamperAlarmSignature = alarmSig;
      emitEventSafe({
        severity: 'critical',
        action: 'LICENSE_TAG_QUOTA_TAMPER_DETECTED',
        detail: audit.reasons.join(' ; ').slice(0, 600),
        metadata: {
          verifiedTagQuota: verifiedQuota,
          excessTags: audit.excessTags.slice(0, 20),
          tamperedTags: audit.tamperedTags.slice(0, 20),
          missingCommittedTags: audit.missingCommittedTags.slice(0, 20),
          tamperedDevices: (audit.tamperedDevices || []).slice(0, 20),
          metaTagLimitTampered: audit.metaTagLimitTampered,
        },
      });
    } else if (!alarmSig) {
      lastTamperAlarmSignature = '';
    }

    return audit;
  }

  /**
   * 5.2 Enforce append-only committed tag rules on ANY communication config save attempt!
   * Rejects unselect/delete (`403 COMMITTED_TAG_IMMUTABLE`), register-swap (`403 COMMITTED_TAG_REGISTER_SWAP_BLOCKED`),
   * device deletion/protocol swap (`403 COMMITTED_DEVICE_IMMUTABLE`/`DEVICE_PROTOCOL_LOCKED`),
   * and over-quota additions (`403 LICENSE_TAG_LIMIT_EXCEEDED`).
   */
  function assertAppendOnlyMutation(nextConfig, { allowAppendingNewTags = false } = {}) {
    if (!licenseService.isEnforced() || !licenseService.isActivated()) {
      return { ok: true, appendedMappings: [] };
    }
    if (!licenseService.isConfigMutationAllowed()) {
      throw makeDomainError(
        403,
        'LICENSE_SAFETY_GRACE_CONFIG_LOCKED',
        'Tag configuration changes are locked while IEC 62443 Safety-First License Grace is active.'
      );
    }

    const regState = committedRegistry.verifyAndReadAll({ force: true });
    if (!regState.seeded || regState.tampered) {
      throw makeDomainError(
        403,
        'COMMITTED_TAG_REGISTRY_TAMPERED',
        `Committed tag registry integrity check failed: ${regState.tamperReason || 'registry not seeded or reset.'}`
      );
    }

    const rawComm = getRawCommConfig();
    const committedDeviceProtocols = buildCommittedDeviceProtocolMap(rawComm?.devices, regState.committedRows);

    return validateAppendOnlyCommMutation({
      committedRows: regState.committedRows,
      committedDeviceProtocols,
      verifiedTagQuota: getVerifiedTagQuota(),
      nextConfig,
      allowAppendingNewTags,
    });
  }

  function recordAppendedTagsFromSave(appendedMappings, { actor = 'engineer', sourceGrantId = 'direct-comm-append', onBeforeCommit = null } = {}) {
    if (!licenseService.isEnforced() || !licenseService.isActivated()) return;
    if (!Array.isArray(appendedMappings) || appendedMappings.length === 0) return;
    committedRegistry.appendCommittedTags(appendedMappings, { sourceGrantId, actor, onBeforeCommit });
  }

  function isTagAuthorized(tagName) {
    const clean = typeof tagName === 'string' ? tagName.trim() : '';
    if (!clean) return false;
    if (!licenseService.isEnforced() || !licenseService.isActivated()) return true;
    const audit = auditAndFilterCommConfig(getRawCommConfig());
    return audit.authorizedTagSet.has(clean);
  }

  /**
   * 5.2 Dynamic Quota & Tamper Guard Summary (ZERO static/hardcoded limits!).
   */
  function getQuotaSummary() {
    const verifiedTagQuota = getVerifiedTagQuota();
    const rawComm = getRawCommConfig();
    const audit = auditAndFilterCommConfig(rawComm);
    const regState = committedRegistry.verifyAndReadAll();
    const committedCount = regState.committedCount;
    const remainingSlots =
      verifiedTagQuota !== null ? Math.max(0, verifiedTagQuota - committedCount) : null;

    const committedCountByDevice = {};
    for (const row of regState.committedRows) {
      if (row.deviceId) {
        committedCountByDevice[row.deviceId] = (committedCountByDevice[row.deviceId] || 0) + 1;
      }
    }

    const appliedUnlocks = typeof licenseService.listAppliedTagUnlocks === 'function'
      ? licenseService.listAppliedTagUnlocks()
      : [];

    return {
      ok: true,
      projectId: pid,
      enforced: licenseService.isEnforced(),
      activated: licenseService.isActivated(),
      verifiedTagQuota,
      committedCount,
      remainingSlots,
      capReached: remainingSlots !== null && remainingSlots === 0,
      committedCountByDevice,
      tamperDetected: audit.tamperDetected,
      reasons: audit.reasons,
      excessTags: audit.excessTags,
      tamperedTags: audit.tamperedTags,
      missingCommittedTags: audit.missingCommittedTags,
      tamperedDevices: audit.tamperedDevices || [],
      metaTagLimitTampered: audit.metaTagLimitTampered,
      appliedUnlocks,
      committedTags: regState.committedRows.map((r) => ({
        tagName: r.tagName,
        deviceId: r.deviceId,
        mappingId: r.mappingId,
        pointId: r.pointId,
        bindingHash: r.bindingHash,
        sourceGrantId: r.sourceGrantId,
        committedBy: r.committedBy,
        committedAt: r.committedAt,
        seq: r.seq,
        locked: true,
      })),
    };
  }

  /**
   * 5.3 Multi-Device Draft Selection Catalog (with per-device RBAC filtering!).
   */
  function getMultiDeviceCatalog({ canAccessDevice = null } = {}) {
    const summary = getQuotaSummary();
    const rawComm = getRawCommConfig();
    const audit = auditAndFilterCommConfig(rawComm);
    const regState = committedRegistry.verifyAndReadAll();

    const allDevices = Array.isArray(audit.filteredConfig?.devices) ? audit.filteredConfig.devices : [];
    const devices = typeof canAccessDevice === 'function'
      ? allDevices.filter((d) => d && d.id && canAccessDevice(d.id))
      : allDevices;
    const authorizedMappings = Array.isArray(audit.filteredConfig?.mappings) ? audit.filteredConfig.mappings : [];
    const committedByTag = new Map(regState.committedRows.map((r) => [r.tagName, r]));
    const allUsedTags = new Set(authorizedMappings.map((m) => m?.tag).filter(Boolean));

    const areaMap = {
      holding_register: 'holding',
      input_register: 'input',
      coil: 'coil',
      discrete_input: 'discrete',
    };

    const deviceCatalogs = devices.map((dev) => {
      const devMappings = authorizedMappings.filter((m) => m && m.deviceId === dev.id);
      const committedTags = devMappings.map((m) => {
        const regRow = committedByTag.get(m.tag);
        return {
          tagName: m.tag,
          mappingId: m.id || m.tag,
          deviceId: dev.id,
          pointId: regRow?.pointId ?? m.catalogPointId ?? m.profilePointId ?? m.pointId ?? null,
          dataType: m.type || m.dataType || 'uint16',
          unit: m.unit || '',
          access: m.access || (m.writeEnabled ? 'read-write' : 'read'),
          addressDisplay: m.address !== undefined ? `${m.area || 'holding'}:${m.address}` : (m.nodeId || m.topic || m.path || ''),
          committed: true,
          locked: true,
          committedAt: regRow?.committedAt || null,
          sourceGrantId: regRow?.sourceGrantId || null,
        };
      });

      const availablePoints = [];
      let profileName = null;
      if (dev.profileId && typeof getCatalogProfileDetail === 'function' && typeof mapCatalogPointToMapping === 'function') {
        let detail = null;
        try {
          detail = getCatalogProfileDetail(dev.profileId);
        } catch {
          detail = null;
        }
        profileName = detail?.profile?.model_name || detail?.profile?.name || null;
        const points = Array.isArray(detail?.points) ? detail.points : [];
        const previewUsed = new Set(allUsedTags);

        for (let idx = 0; idx < points.length; idx += 1) {
          const pt = points[idx];
          if (!pt) continue;
          let preview;
          try {
            preview = mapCatalogPointToMapping(dev, pt, new Set(), idx);
          } catch {
            continue;
          }
          if (!preview || !preview.tag) continue;

          const alreadyCommitted = devMappings.some((m) => {
            const mPtId = m.catalogPointId ?? m.profilePointId ?? m.pointId;
            if (mPtId !== undefined && mPtId !== null && String(mPtId) === String(pt.id)) return true;
            if (m.tag === preview.tag) return true;
            if (m.address !== undefined && preview.address !== undefined && Number(m.address) === Number(preview.address)) {
              const ptArea = pt.modbus ? (areaMap[pt.modbus.memoryArea] || pt.modbus.memoryArea) : preview.area;
              if (!ptArea || m.area === ptArea) return true;
            }
            if (preview.nodeId && m.nodeId && m.nodeId === preview.nodeId) return true;
            return false;
          });
          if (alreadyCommitted) continue;

          let suggestedTag = String(preview.tag).trim();
          if (previewUsed.has(suggestedTag)) {
            let suffix = 2;
            while (previewUsed.has(`${suggestedTag}_${suffix}`)) suffix += 1;
            suggestedTag = `${suggestedTag}_${suffix}`.slice(0, 158);
          }
          previewUsed.add(suggestedTag);

          const displayAddress =
            pt.modbus?.originalAddress ||
            (pt.modbus?.wireAddress !== undefined && pt.modbus?.wireAddress !== null
              ? `0x${Number(pt.modbus.wireAddress).toString(16).toUpperCase().padStart(4, '0')}`
              : (preview.address !== undefined ? `${preview.area || 'holding'}:${preview.address}` : (preview.nodeId || pt.nativeMapping?.displayAddress || '')));

          availablePoints.push({
            pointId: String(pt.id),
            pointCode: pt.pointCode || `PT_${pt.id}`,
            name: pt.name || pt.pointCode || suggestedTag,
            tagName: suggestedTag,
            dataType: preview.type || pt.dataType || 'uint16',
            unit: preview.unit || pt.unit || '',
            access: preview.access || (pt.writeAllowed ? 'read-write' : 'read'),
            writeEnabled: Boolean(preview.writeEnabled),
            displayAddress,
            deviceId: dev.id,
            deviceName: dev.name || dev.id,
            committed: false,
            locked: false,
          });
        }
      }

      return {
        deviceId: dev.id,
        deviceName: dev.name || dev.id,
        protocol: dev.protocol || '',
        serialPath: dev.serialPath || null,
        host: dev.host || null,
        port: dev.port ?? null,
        unitId: dev.unitId ?? null,
        profileId: dev.profileId ?? null,
        profileName,
        committedCount: committedTags.length,
        availableCount: availablePoints.length,
        supportsCustomManualMapping: true,
        committedTags,
        availablePoints,
      };
    });

    return {
      ok: true,
      projectId: pid,
      verifiedTagQuota: summary.verifiedTagQuota,
      committedCount: summary.committedCount,
      remainingSlots: summary.remainingSlots,
      capReached: summary.capReached,
      tamperDetected: summary.tamperDetected,
      reasons: summary.reasons,
      devices: deviceCatalogs,
    };
  }

  /**
   * Resolve draft selection items (catalog points OR custom wire mappings) into concrete validated
   * CommunicationManager-compatible mappings across multiple devices.
   */
  function resolveDraftItemsToMappings({ items, devices, existingMappings, canAccessDevice = null }) {
    const deviceById = new Map(devices.map((d) => [d.id, d]));
    const profileDetailCache = new Map();
    const usedTags = new Set(existingMappings.map((m) => String(m?.tag || '').trim()).filter(Boolean));
    const existingBindingHashes = new Set(existingMappings.map((m) => computeTagBindingHash(m)));
    const draftBindingHashes = new Set();

    const resolvedMappings = [];
    const touchedDeviceIds = new Set();

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (typeof canAccessDevice === 'function' && !canAccessDevice(item.deviceId)) {
        throw makeDomainError(
          403,
          'DEVICE_FORBIDDEN',
          `Access denied: device "${item.deviceId}" is not assigned to your account.`
        );
      }
      const dev = deviceById.get(item.deviceId);
      if (!dev) {
        throw makeDomainError(400, 'UNKNOWN_DEVICE', `Device "${item.deviceId}" not found.`);
      }

      let mapped = null;
      if (item.pointId && dev.profileId && typeof getCatalogProfileDetail === 'function' && typeof mapCatalogPointToMapping === 'function') {
        let detail = profileDetailCache.get(String(dev.profileId));
        if (detail === undefined) {
          detail = getCatalogProfileDetail(dev.profileId) || null;
          profileDetailCache.set(String(dev.profileId), detail);
        }
        const pt = (detail?.points || []).find((p) => String(p.id) === String(item.pointId));
        if (!pt) {
          throw makeDomainError(
            404,
            'CATALOG_POINT_NOT_FOUND',
            `Catalog pointId "${item.pointId}" was not found in profile ${dev.profileId} for device "${dev.name || dev.id}".`
          );
        }
        mapped = mapCatalogPointToMapping(dev, pt, usedTags, i);
        if (item.tagName) {
          mapped.tag = item.tagName;
        }
        mapped.catalogPointId = pt.id;
        mapped.pointId = pt.id;
        if (mapped.unit === '') delete mapped.unit;
      } else if (item.mapping && typeof item.mapping === 'object') {
        const rawM = item.mapping;
        assertNoPrototypePollution(rawM, `mapping[${i}]`);
        const cleanTag = normalizeTagNameStrict(item.tagName || rawM.tag);
        const proto = String(dev.protocol || '').trim().toLowerCase();

        const rawType = String(rawM.type || rawM.dataType || 'uint16').trim().toLowerCase();
        if (!VALID_CUSTOM_DATA_TYPES.has(rawType)) {
          throw makeDomainError(400, 'INVALID_MAPPING_TYPE', `Unsupported data type "${rawType}" for tag "${cleanTag}".`);
        }

        const rawAccess = rawM.access !== undefined ? String(rawM.access).trim().toLowerCase() : 'read';
        if (!VALID_ACCESS_MODES.has(rawAccess)) {
          throw makeDomainError(400, 'INVALID_MAPPING_ACCESS', `Unsupported access mode "${rawAccess}" for tag "${cleanTag}".`);
        }
        const writable = rawAccess === 'write' || rawAccess === 'read-write';

        const scaleVal = rawM.scale !== undefined && rawM.scale !== null && rawM.scale !== '' ? Number(rawM.scale) : 1;
        const offsetVal = rawM.offset !== undefined && rawM.offset !== null && rawM.offset !== '' ? Number(rawM.offset) : 0;
        if (!Number.isFinite(scaleVal) || scaleVal === 0 || !Number.isFinite(offsetVal)) {
          throw makeDomainError(400, 'INVALID_MAPPING_SCALE', `Tag "${cleanTag}" requires finite non-zero scale and finite offset.`);
        }

        mapped = {
          id: `map_p5_${randomUUID().slice(0, 12)}`,
          deviceId: dev.id,
          tag: cleanTag,
          type: rawType,
          scale: scaleVal,
          offset: offsetVal,
          access: rawAccess,
          enabled: true,
        };

        // Omit `unit` completely when empty — CommunicationManager validateConfig rejects `unit: ""`!
        const cleanUnit = typeof rawM.unit === 'string' ? rawM.unit.trim() : '';
        if (cleanUnit) {
          if (cleanUnit.length > 80) {
            throw makeDomainError(400, 'INVALID_MAPPING_UNIT', `Unit for tag "${cleanTag}" exceeds 80 characters.`);
          }
          mapped.unit = cleanUnit;
        }

        if (rawM.writeMin !== undefined && rawM.writeMin !== null && rawM.writeMin !== '') {
          const wMin = Number(rawM.writeMin);
          if (!Number.isFinite(wMin)) {
            throw makeDomainError(400, 'INVALID_WRITE_LIMIT', `writeMin for tag "${cleanTag}" must be a finite number.`);
          }
          mapped.writeMin = wMin;
        }
        if (rawM.writeMax !== undefined && rawM.writeMax !== null && rawM.writeMax !== '') {
          const wMax = Number(rawM.writeMax);
          if (!Number.isFinite(wMax)) {
            throw makeDomainError(400, 'INVALID_WRITE_LIMIT', `writeMax for tag "${cleanTag}" must be a finite number.`);
          }
          mapped.writeMax = wMax;
        }
        if (mapped.writeMin !== undefined && mapped.writeMax !== undefined && mapped.writeMin > mapped.writeMax) {
          throw makeDomainError(400, 'INVALID_WRITE_LIMIT', `writeMin cannot exceed writeMax on tag "${cleanTag}".`);
        }

        if (proto.startsWith('modbus')) {
          const area = rawM.area !== undefined && String(rawM.area).trim() !== ''
            ? String(rawM.area).trim().toLowerCase()
            : 'holding';
          if (!VALID_MODBUS_AREAS.has(area)) {
            throw makeDomainError(400, 'INVALID_MAPPING_AREA', `Unsupported Modbus area "${area}" for tag "${cleanTag}".`);
          }
          if (rawType === 'number' || rawType === 'string') {
            throw makeDomainError(400, 'INVALID_MAPPING_TYPE', `Modbus tag "${cleanTag}" requires a fixed register type (uint16, int16, uint32, int32, float32, float64, or boolean).`);
          }
          if ((area === 'coil' || area === 'discrete') && rawType !== 'boolean') {
            throw makeDomainError(400, 'INVALID_MAPPING_TYPE', `Modbus ${area} tag "${cleanTag}" requires boolean type.`);
          }
          if (rawM.address === undefined || rawM.address === null || rawM.address === '') {
            throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `Modbus tag "${cleanTag}" requires an integer register address (0..65535).`);
          }
          const addrNum = Number(rawM.address);
          const regCount = modbusRegisterCount(rawType);
          if (!Number.isInteger(addrNum) || addrNum < 0 || addrNum > 65535 || addrNum + regCount > 65536) {
            throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `Modbus tag "${cleanTag}" register address out of valid range (0..65535).`);
          }
          const byteOrder = rawM.byteOrder !== undefined && String(rawM.byteOrder).trim() !== ''
            ? String(rawM.byteOrder).trim().toUpperCase()
            : 'ABCD';
          if (!VALID_BYTE_ORDERS.has(byteOrder)) {
            throw makeDomainError(400, 'INVALID_BYTE_ORDER', `Unsupported byteOrder "${byteOrder}" for tag "${cleanTag}".`);
          }
          mapped.area = area;
          mapped.address = addrNum;
          mapped.byteOrder = byteOrder;

          const isAscii = proto === 'modbus-ascii';
          if (writable) {
            if (rawType === 'float64' && !isAscii) {
              throw makeDomainError(400, 'INVALID_MAPPING_WRITE', `Float64 Modbus tag "${cleanTag}" supports read-only access.`);
            }
            const allowedFcs =
              area === 'coil'
                ? [5, 15]
                : area === 'holding' && rawType !== 'boolean'
                  ? (regCount === 1 ? [6, 16] : [16])
                  : [];
            if (allowedFcs.length === 0) {
              throw makeDomainError(400, 'INVALID_MAPPING_WRITE', `Modbus ${area} (${rawType}) tag "${cleanTag}" is read-only.`);
            }
            const fc = rawM.writeFunctionCode !== undefined && rawM.writeFunctionCode !== null && rawM.writeFunctionCode !== ''
              ? Number(rawM.writeFunctionCode)
              : allowedFcs[0];
            if (!allowedFcs.includes(fc)) {
              throw makeDomainError(
                400,
                'INVALID_WRITE_FUNCTION_CODE',
                `Modbus tag "${cleanTag}" writeFunctionCode must be one of [${allowedFcs.join(', ')}].`
              );
            }
            mapped.writeFunctionCode = fc;
            mapped.writeEnabled = true;
          } else {
            // Read-only Modbus points MUST NOT carry writeEnabled: true or writeFunctionCode (config.mjs:151)
            delete mapped.writeMin;
            delete mapped.writeMax;
          }
        } else if (proto === 'opc-ua' || proto === 'opc-ua-native') {
          const nodeId = typeof rawM.nodeId === 'string' ? rawM.nodeId.trim() : '';
          if (!nodeId || nodeId.length > 256) {
            throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `OPC UA tag "${cleanTag}" requires a non-empty nodeId (<= 256 chars).`);
          }
          mapped.nodeId = nodeId;
          if (writable) mapped.writeEnabled = true;
        } else if (proto === 'mqtt') {
          const topic = typeof rawM.topic === 'string' ? rawM.topic.trim() : '';
          if (!topic || topic.length > 256 || /[+#]/.test(topic)) {
            throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `MQTT tag "${cleanTag}" requires an exact non-wildcard topic (<= 256 chars).`);
          }
          mapped.topic = topic;
          if (rawM.path !== undefined) {
            const p = String(rawM.path).trim();
            if (p.length > 160) throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `MQTT path exceeds 160 chars.`);
            mapped.path = p;
          }
          if (writable) mapped.writeEnabled = true;
        } else if (proto === 'tcp-json') {
          const p = typeof rawM.path === 'string' ? rawM.path.trim() : '';
          if (!p || p.length > 160) {
            throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `TCP JSON tag "${cleanTag}" requires a non-empty JSON path (<= 160 chars).`);
          }
          mapped.path = p;
        } else if (proto === 'siemens-s7') {
          const s7Area = rawM.s7Area !== undefined && String(rawM.s7Area).trim() !== ''
            ? String(rawM.s7Area).trim().toUpperCase()
            : 'DB';
          if (!VALID_S7_AREAS.has(s7Area)) {
            throw makeDomainError(400, 'INVALID_MAPPING_AREA', `Unsupported S7 area "${s7Area}" for tag "${cleanTag}".`);
          }
          if (s7Area === 'DB') {
            const dbNum = Number(rawM.dbNumber);
            if (!Number.isInteger(dbNum) || dbNum < 1 || dbNum > 65535) {
              throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `S7 DB tag "${cleanTag}" requires dbNumber integer (1..65535).`);
            }
            mapped.dbNumber = dbNum;
          } else {
            mapped.s7Area = s7Area;
          }
          const byteOff = Number(rawM.byteOffset);
          if (!Number.isInteger(byteOff) || byteOff < 0 || byteOff > 65535) {
            throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `S7 tag "${cleanTag}" requires byteOffset integer (0..65535).`);
          }
          mapped.byteOffset = byteOff;
          if (rawType === 'boolean') {
            const bitOff = rawM.bitOffset !== undefined && rawM.bitOffset !== null ? Number(rawM.bitOffset) : 0;
            if (!Number.isInteger(bitOff) || bitOff < 0 || bitOff > 7) {
              throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `S7 boolean tag "${cleanTag}" requires bitOffset integer (0..7).`);
            }
            mapped.bitOffset = bitOff;
          }
          if (writable) mapped.writeEnabled = true;
        } else {
          // Generic/plugin protocol custom mapping with strict field length bounds
          if (rawM.address !== undefined && rawM.address !== null && rawM.address !== '') {
            const addrNum = Number(rawM.address);
            if (!Number.isInteger(addrNum) || addrNum < 0 || addrNum > 65535) {
              throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `Tag "${cleanTag}" has invalid numeric address.`);
            }
            mapped.address = addrNum;
          }
          if (rawM.nodeId !== undefined) {
            const s = String(rawM.nodeId).trim();
            if (s.length > 256) throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `nodeId exceeds 256 chars.`);
            if (s) mapped.nodeId = s;
          }
          if (rawM.path !== undefined) {
            const s = String(rawM.path).trim();
            if (s.length > 160) throw makeDomainError(400, 'INVALID_MAPPING_ADDRESS', `path exceeds 160 chars.`);
            if (s) mapped.path = s;
          }
          if (writable) mapped.writeEnabled = true;
        }

        if (rawM.driverFields && typeof rawM.driverFields === 'object' && !Array.isArray(rawM.driverFields)) {
          assertNoPrototypePollution(rawM.driverFields, `mapping[${i}].driverFields`);
          if (JSON.stringify(rawM.driverFields).length > 4096) {
            throw makeDomainError(400, 'INVALID_MAPPING_DRIVER_FIELDS', `driverFields for tag "${cleanTag}" exceeds 4KB.`);
          }
          mapped.driverFields = rawM.driverFields;
        }
      } else {
        throw makeDomainError(
          400,
          'INVALID_DRAFT_ITEM',
          `Selection for device "${dev.name || dev.id}" requires either a valid catalog pointId or mapping specification.`
        );
      }

      const finalTag = normalizeTagNameStrict(mapped.tag);
      if (usedTags.has(finalTag)) {
        throw makeDomainError(409, 'TAG_ALREADY_COMMITTED', `Tag "${finalTag}" already exists or is duplicated in draft.`);
      }
      mapped.tag = finalTag;
      mapped.deviceId = dev.id;
      mapped.enabled = true;
      if (mapped.unit === '') delete mapped.unit;
      if (!mapped.id) mapped.id = `map_p5_${randomUUID().slice(0, 12)}`;

      const bHash = computeTagBindingHash(mapped);
      if (existingBindingHashes.has(bHash) || draftBindingHashes.has(bHash)) {
        throw makeDomainError(
          409,
          'DUPLICATE_WIRE_BINDING',
          `Tag "${finalTag}" duplicates an already committed or selected register/address binding on device "${dev.name || dev.id}".`
        );
      }
      draftBindingHashes.add(bHash);
      usedTags.add(finalTag);
      touchedDeviceIds.add(dev.id);
      resolvedMappings.push(mapped);
    }

    return { resolvedMappings, touchedDeviceIds: [...touchedDeviceIds] };
  }

  /**
   * 5.3 Preview Multi-Device Draft Selection (dry-run validation & live dynamic quota counters).
   */
  function previewMultiDeviceDraft(rawBody, { canAccessDevice = null } = {}) {
    const selections = Array.isArray(rawBody?.selections) ? rawBody.selections : [];
    const verifiedTagQuota = getVerifiedTagQuota();
    const regState = committedRegistry.verifyAndReadAll({ force: true });
    if (!regState.seeded || regState.tampered) {
      throw makeDomainError(403, 'COMMITTED_TAG_REGISTRY_TAMPERED', regState.tamperReason || 'Committed tag registry tampered or reset.');
    }
    const audit = auditAndFilterCommConfig(getRawCommConfig());
    const devices = audit.filteredConfig.devices || [];
    const existingMappings = audit.filteredConfig.mappings || [];

    const check = validateMultiDeviceDraftSelection({
      devices,
      committedRows: regState.committedRows,
      existingMappings,
      verifiedTagQuota,
      draftItems: selections,
      requireConfirmation: false,
    });

    const { resolvedMappings, touchedDeviceIds } = resolveDraftItemsToMappings({
      items: check.items,
      devices,
      existingMappings,
      canAccessDevice,
    });

    return {
      ok: true,
      committedCount: check.committedCount,
      draftCount: check.draftCount,
      projectedTotal: check.projectedTotal,
      verifiedTagQuota: check.verifiedTagQuota,
      remainingBeforeDraft: check.remainingBeforeDraft,
      remainingAfterDraft: check.remainingAfterDraft,
      capReached: check.capReached,
      perDeviceCounts: check.perDeviceCounts,
      touchedDeviceIds,
      resolvedMappings: resolvedMappings.map((m) => ({
        tag: m.tag,
        deviceId: m.deviceId,
        type: m.type || 'uint16',
        unit: m.unit || '',
        access: m.access || 'read',
        address: m.address ?? null,
        area: m.area ?? null,
        writeFunctionCode: m.writeFunctionCode ?? null,
        pointId: m.pointId ?? null,
      })),
    };
  }

  /**
   * 5.3 Permanently Commit Multi-Device Draft Tags (Atomic Single-Tx Append-Only) + Zero-Restart Hot-Reload!
   */
  async function commitMultiDeviceDraft(rawBody, { actor = 'engineer', canAccessDevice = null } = {}) {
    if (!licenseService.isEnforced() || !licenseService.isActivated()) {
      throw makeDomainError(409, 'NOT_ACTIVATED', 'Runtime license must be activated before committing tags.');
    }
    if (!licenseService.isTagExpansionAllowed()) {
      throw makeDomainError(
        403,
        'LICENSE_SAFETY_GRACE_CONFIG_LOCKED',
        'Tag commits are locked while IEC 62443 Safety-First License Grace is active.'
      );
    }
    if (commitInFlight) {
      throw makeDomainError(409, 'TAG_COMMIT_IN_PROGRESS', 'Another tag commit operation is already in progress.');
    }

    commitInFlight = true;
    try {
      const selections = Array.isArray(rawBody?.selections) ? rawBody.selections : [];
      const confirmPermanentCommit = rawBody?.confirmPermanentCommit === true;
      const verifiedTagQuota = getVerifiedTagQuota();

      const regState = committedRegistry.verifyAndReadAll({ force: true });
      if (!regState.seeded || regState.tampered) {
        throw makeDomainError(403, 'COMMITTED_TAG_REGISTRY_TAMPERED', regState.tamperReason || 'Committed tag registry tampered or reset.');
      }

      const audit = auditAndFilterCommConfig(getRawCommConfig());
      const devices = audit.filteredConfig.devices || [];
      const existingMappings = audit.filteredConfig.mappings || [];

      const check = validateMultiDeviceDraftSelection({
        devices,
        committedRows: regState.committedRows,
        existingMappings,
        verifiedTagQuota,
        draftItems: selections,
        requireConfirmation: true,
        confirmPermanentCommit,
      });

      const { resolvedMappings, touchedDeviceIds } = resolveDraftItemsToMappings({
        items: check.items,
        devices,
        existingMappings,
        canAccessDevice,
      });

      const appliedUnlocks = typeof licenseService.listAppliedTagUnlocks === 'function'
        ? licenseService.listAppliedTagUnlocks()
        : [];
      const latestGrantId = appliedUnlocks.length > 0
        ? appliedUnlocks[appliedUnlocks.length - 1].grantId
        : 'license-base-quota';

      const cleanActor = String(actor || 'engineer').trim().slice(0, 120) || 'engineer';
      const nextCommConfig = {
        version: 1,
        devices,
        mappings: [...existingMappings, ...resolvedMappings],
      };

      // 0. Run ALL pre-commit domain/entitlement/driver validations BEFORE opening SQLite transaction!
      if (typeof validateCommConfigBeforeCommit === 'function') {
        validateCommConfigBeforeCommit(nextCommConfig);
      }

      // 1. ATOMIC SINGLE SQLite TRANSACTION:
      //    Insert `ngx_committed_tags` + update `ngx_committed_tag_meta` + update `runtime_project_comm`
      //    & `runtime_device_configs` in ONE `BEGIN IMMEDIATE ... COMMIT` tx, then write DPAPI anchors!
      let updatedReg;
      if (typeof writeCommConfigInTx === 'function') {
        updatedReg = committedRegistry.appendCommittedTags(resolvedMappings, {
          sourceGrantId: latestGrantId,
          actor: cleanActor,
          onBeforeCommit: () => {
            writeCommConfigInTx(nextCommConfig);
          },
        });
        if (typeof afterCommConfigCommitted === 'function') {
          await afterCommConfigCommitted(nextCommConfig);
        }
      } else {
        updatedReg = committedRegistry.appendCommittedTags(resolvedMappings, {
          sourceGrantId: latestGrantId,
          actor: cleanActor,
        });
        await saveCommittedCommConfig(nextCommConfig);
      }

      // 2. Zero-Restart COM4/Modbus RTU Session-Safe Hot-Reload + TagBus immediate poll
      let hotReload = { reloadedDevices: [], untouchedDevices: [], serialPortsSerialized: [] };
      if (typeof onHotReloadCommittedTags === 'function') {
        hotReload = (await onHotReloadCommittedTags({
          projectId: pid,
          newMappings: resolvedMappings,
          touchedDeviceIds,
          fullCommConfig: nextCommConfig,
        })) || hotReload;
      }

      emitEventSafe({
        severity: 'info',
        action: 'LICENSE_TAGS_COMMITTED',
        detail: `Permanently committed ${resolvedMappings.length} new tag(s) across ${touchedDeviceIds.length} device(s) (${updatedReg.committedCount}/${verifiedTagQuota}) by "${cleanActor}" with zero restart.`,
        metadata: {
          addedTags: resolvedMappings.map((m) => m.tag),
          touchedDeviceIds,
          perDeviceCounts: check.perDeviceCounts,
          committedCount: updatedReg.committedCount,
          verifiedTagQuota,
          actor: cleanActor,
        },
      });

      return {
        ok: true,
        committedTags: resolvedMappings.map((m) => ({
          tag: m.tag,
          deviceId: m.deviceId,
          mappingId: m.id,
          type: m.type || 'uint16',
          unit: m.unit || '',
          access: m.access || 'read',
          writeFunctionCode: m.writeFunctionCode ?? null,
        })),
        addedCount: resolvedMappings.length,
        touchedDeviceIds,
        perDeviceCounts: check.perDeviceCounts,
        committedCount: updatedReg.committedCount,
        verifiedTagQuota,
        remainingSlots: Math.max(0, verifiedTagQuota - updatedReg.committedCount),
        hotReload,
        nextStep: 'feature-builder',
      };
    } finally {
      commitInFlight = false;
    }
  }

  /**
   * Compute locked tag assignments per built-in tag-target feature so multi-batch unlocks
   * NEVER drop Batch 1 tags or initial tags when assigning Batch 2 tags!
   */
  function computeLockedAssignments(builtInIds, currentFeatureConfig, committedTags) {
    const lockedAssignments = {};
    const existingFeatureTags = currentFeatureConfig?.featureTags || {};

    // Identify latest non-initial grant batch so tags from earlier batches stay locked too
    let latestGrantId = null;
    for (let i = committedTags.length - 1; i >= 0; i -= 1) {
      const gid = committedTags[i].sourceGrantId;
      if (gid && gid !== 'initial-license-base') {
        latestGrantId = gid;
        break;
      }
    }
    const priorBatchOrInitialTags = committedTags
      .filter((t) => !t.isNewlyCommitted || (latestGrantId && t.sourceGrantId !== latestGrantId))
      .map((t) => t.tag);

    for (const fid of builtInIds) {
      if (!STANDALONE_FEATURE_TAG_TARGETS.includes(fid)) continue;
      if (existingFeatureTags[fid] === 'ALL') {
        lockedAssignments[fid] = committedTags.map((t) => t.tag);
      } else if (Array.isArray(existingFeatureTags[fid])) {
        lockedAssignments[fid] = [...existingFeatureTags[fid]];
      } else if (fid === 'historian' && Array.isArray(currentFeatureConfig?.historian?.tags)) {
        lockedAssignments[fid] = [...currentFeatureConfig.historian.tags];
      } else if (fid === 'trends' && Array.isArray(currentFeatureConfig?.trends?.defaultTags)) {
        lockedAssignments[fid] = [...currentFeatureConfig.trends.defaultTags];
      } else {
        lockedAssignments[fid] = [...priorBatchOrInitialTags];
      }
    }
    return lockedAssignments;
  }

  /**
   * 5.4 Standalone `Continue to Feature Builder` State:
   * Shows ONLY built-in modules in this runtime; existing assignments marked locked; committed tags listed.
   */
  function getStandaloneFeatureBuilderState() {
    const rawBuiltIn = getBuiltInFeatureModules();
    const builtInModules = rawBuiltIn.map((m) => ({
      ...m,
      supportsTagAssignment: STANDALONE_FEATURE_TAG_TARGETS.includes(m.id),
    }));
    const builtInIds = builtInModules.map((m) => m.id);
    const currentFeatureConfig = getCurrentFeatureConfig() || {};
    const audit = auditAndFilterCommConfig(getRawCommConfig());
    const regState = committedRegistry.verifyAndReadAll();
    const authorizedMappings = audit.filteredConfig?.mappings || [];
    const deviceNameById = new Map((audit.filteredConfig?.devices || []).map((d) => [d.id, d.name || d.id]));
    const regByTag = new Map(regState.committedRows.map((r) => [r.tagName, r]));

    const committedTags = authorizedMappings.map((m) => {
      const row = regByTag.get(m.tag);
      const isInitial = !row || row.sourceGrantId === 'initial-license-base';
      return {
        tag: m.tag,
        deviceId: m.deviceId || '',
        deviceName: deviceNameById.get(m.deviceId) || m.deviceId || '',
        dataType: m.type || m.dataType || 'number',
        unit: m.unit || '',
        access: m.access || 'read',
        writeEnabled: Boolean(m.writeEnabled || m.access === 'write' || m.access === 'read-write'),
        isNewlyCommitted: !isInitial,
        sourceGrantId: row?.sourceGrantId || null,
        committedAt: row?.committedAt || null,
      };
    });

    const lockedAssignments = computeLockedAssignments(builtInIds, currentFeatureConfig, committedTags);

    return {
      ok: true,
      projectId: pid,
      builtInModules,
      builtInModuleIds: builtInIds,
      tagTargetModuleIds: builtInIds.filter((id) => STANDALONE_FEATURE_TAG_TARGETS.includes(id)),
      featureConfig: currentFeatureConfig,
      lockedAssignments,
      lockedAlarmRules: Array.isArray(currentFeatureConfig.alarms?.rules) ? currentFeatureConfig.alarms.rules : [],
      committedTags,
      newlyCommittedTags: committedTags.filter((t) => t.isNewlyCommitted),
      verifiedTagQuota: getVerifiedTagQuota(),
      committedCount: regState.committedCount,
    };
  }

  /**
   * 5.4 Apply Additive Standalone Feature Builder Assignments (Built-In Features Only, Existing Locked, Zero Restart!).
   */
  async function applyStandaloneFeatureBuilder(incomingPatch, { actor = 'engineer' } = {}) {
    if (!licenseService.isEnforced() || !licenseService.isActivated()) {
      throw makeDomainError(409, 'NOT_ACTIVATED', 'Runtime license must be activated before modifying standalone features.');
    }
    if (!licenseService.isConfigMutationAllowed()) {
      throw makeDomainError(
        403,
        'LICENSE_SAFETY_GRACE_CONFIG_LOCKED',
        'Feature configuration changes are locked while IEC 62443 Safety-First License Grace is active.'
      );
    }

    const stateBefore = getStandaloneFeatureBuilderState();
    const builtInModuleIds = stateBefore.builtInModuleIds;
    const currentFeatureConfig = stateBefore.featureConfig || {};
    const audit = auditAndFilterCommConfig(getRawCommConfig());
    const committedMappings = audit.filteredConfig?.mappings || [];

    const validated = validateStandaloneFeatureBuilderApply({
      projectId: pid,
      builtInModuleIds,
      currentFeatureConfig,
      committedMappings,
      lockedAssignments: stateBefore.lockedAssignments,
      incomingPatch,
    });

    const cleanActor = String(actor || 'engineer').trim().slice(0, 120) || 'engineer';
    const note = typeof incomingPatch?.note === 'string' && incomingPatch.note.trim()
      ? incomingPatch.note.trim().slice(0, 240)
      : `Standalone Feature Builder live update (${validated.addedAlarmRules.length} new alarm rule(s))`;

    let liveSyncResult = { ok: true };
    if (typeof applyStandaloneFeatureConfig === 'function') {
      liveSyncResult = (await applyStandaloneFeatureConfig({
        projectId: pid,
        mergedFeatureConfig: validated.mergedFeatureConfig,
        addedAlarmRules: validated.addedAlarmRules,
        committedMappings,
        actor: cleanActor,
        note,
      })) || liveSyncResult;
    }

    emitEventSafe({
      severity: 'info',
      action: 'STANDALONE_FEATURE_BUILDER_APPLIED',
      detail: `Applied live standalone feature assignments across built-in modules (${builtInModuleIds.join(', ')}) by "${cleanActor}" with zero restart.`,
      metadata: {
        builtInModuleIds,
        addedAlarmRuleCount: validated.addedAlarmRules.length,
        actor: cleanActor,
      },
    });

    return {
      ok: true,
      zeroRestart: true,
      builtInModuleIds,
      addedAlarmRules: validated.addedAlarmRules,
      liveSync: liveSyncResult,
      state: getStandaloneFeatureBuilderState(),
    };
  }

  return Object.freeze({
    initializeCommittedRegistry,
    auditAndFilterCommConfig,
    assertAppendOnlyMutation,
    recordAppendedTagsFromSave,
    isTagAuthorized,
    isCommitInFlight: () => commitInFlight,
    getLastAuditSnapshot: () => ({ ...lastAuditSnapshot, authorizedTagSet: undefined }),
    getQuotaSummary,
    getMultiDeviceCatalog,
    previewMultiDeviceDraft,
    commitMultiDeviceDraft,
    getStandaloneFeatureBuilderState,
    applyStandaloneFeatureBuilder,
  });
}
